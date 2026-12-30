import http from 'node:http';
import { PGlite } from '@electric-sql/pglite';

/**
 * A throwaway Postgres that answers like Neon's HTTP endpoint, so the real
 * site code can run against it unchanged. Used by the admin tests and by
 * `node tests/support/safe-dev.mjs`. Nothing here ever reaches the live shop.
 */
export async function createLocalDb() {
  const db = new PGlite();
  const types = (await db.query('SELECT oid::int AS oid FROM pg_type')).rows.map((row) => row.oid);
  // Neon sends every value as Postgres's own text; the driver turns it into JS.
  const asText = Object.fromEntries(types.map((oid) => [oid, (value) => value]));

  const run = async (target, { query, params = [] }) => {
    const result = await target.query(query, params, { rowMode: 'array', parsers: asText, serializers: asText });
    return {
      command: query.trim().split(/\s+/, 1)[0].toUpperCase(),
      rowCount: result.affectedRows || result.rows.length,
      rowAsArray: true,
      fields: result.fields,
      rows: result.rows
    };
  };

  /** Same body in, same body out as Neon's POST /sql. */
  const answer = async (body) => {
    try {
      if (!Array.isArray(body.queries)) return { status: 200, body: await run(db, body) };
      const results = await db.transaction(async (tx) => {
        const done = [];
        for (const query of body.queries) done.push(await run(tx, query));
        return done;
      });
      return { status: 200, body: { results } };
    } catch (error) {
      return { status: 400, body: { message: error.message, code: error.code, severity: error.severity, detail: error.detail } };
    }
  };

  return { db, answer };
}

export async function serveLocalDb(port) {
  const { db, answer } = await createLocalDb();
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const result = await answer(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    response.writeHead(result.status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(result.body));
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { db, server, port: server.address().port };
}
