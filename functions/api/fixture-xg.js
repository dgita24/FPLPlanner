const CACHE_SECONDS = 3600;

function parseCsv(text) {
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];

    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        value += c;
      }
    } else if (c === '"' && value === '') {
      quoted = true;
    } else if (c === ',') {
      row.push(value);
      value = '';
    } else if (c === '\n') {
      row.push(value.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      value = '';
    } else {
      value += c;
    }
  }

  if (quoted) throw new Error('Unterminated quoted CSV value');

  if (value !== '' || row.length) {
    row.push(value.replace(/\r$/, ''));
    rows.push(row);
  }

  return rows;
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const season = url.searchParams.get('season');
  const gw = url.searchParams.get('gw');

  if (
    !/^(20\d{2})$/.test(season || '') ||
    !/^(?:[1-9]|[12]\d|3[0-8])$/.test(gw || '')
  ) {
    return Response.json(
      { error: 'Invalid season or gameweek' },
      { status: 400 }
    );
  }

  const cacheKey = new Request(
    `${url.origin}/api/fixture-xg?season=${season}&gw=${gw}`
  );
  const cached = await caches.default.match(cacheKey);
  if (cached) return cached;

  try {
    const next = String(Number(season) + 1);
    const source =
      `https://raw.githubusercontent.com/olbauday/FPL-Core-Insights/main/data/` +
      `${season}-${next}/By%20Tournament/Premier%20League/GW${gw}/matches.csv`;

    const upstream = await fetch(source);
    if (!upstream.ok) {
      throw new Error(`xG source returned HTTP ${upstream.status}`);
    }

    const rows = parseCsv(await upstream.text());
    const header = rows.shift();
    const fields = [
      'home_team',
      'away_team',
      'kickoff_time',
      'home_score',
      'away_score',
      'home_expected_goals_xg',
      'away_expected_goals_xg',
      'finished',
    ];

    if (!header || fields.some(field => !header.includes(field))) {
      throw new Error('xG source has unexpected columns');
    }

    const index = Object.fromEntries(
      fields.map(field => [field, header.indexOf(field)])
    );

    const matches = rows
      .filter(row => row.some(value => value !== ''))
      .map(row => {
        if (row.length !== header.length) {
          throw new Error('xG source has a malformed row');
        }

        return Object.fromEntries(
          fields.map(field => [field, row[index[field]]])
        );
      });

    const response = Response.json(
      { season: Number(season), gw: Number(gw), matches },
      { headers: { 'Cache-Control': `public, max-age=${CACHE_SECONDS}` } }
    );

    context.waitUntil(caches.default.put(cacheKey, response.clone()));
    return response;
  } catch (error) {
    console.error('Fixture xG data unavailable:', error);

    return Response.json(
      { error: 'Fixture xG data unavailable' },
      {
        status: 502,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  }
}
