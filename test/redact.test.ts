import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MASK, isSensitiveName, redactArgs, redactDeep, redactEnv, redactText, secretsFromEnv } from '../src/util/redact.js';

// All values are made up
const SECRET = 'Zk3vQ9xLr7TmB2wYp8Ns';
const UUID = '11111111-2222-3333-4444-555555555555';

test('sensitive names', () => {
  for (const n of [
    'JWT_SIGNING_KEY', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'ALLOWED_SUBJECTS', 'DB_PASS',
    'POSTGRES_PASSWORD', 'PGPASSWORD', 'RADARR_API_KEY', 'crowdsecLapiKey', 'X-Api-Key',
    'WIREGUARD_PRIVATE_KEY', 'INLEED_TOKEN_DNS', 'HEALTHCHECKS_API_KEY_RO', 'COOKIE_SECRET',
  ]) assert.ok(isSensitiveName(n), n);
  for (const n of [
    'BACKEND_URL', 'KEYCLOAK_HOST', 'PORT', 'TZ', 'PWD', 'GATEWAY_NAME', 'ALLOW_TOOLS',
    'authResponseHeaders', 'MONKEY', 'BYPASS',
  ]) assert.ok(!isSensitiveName(n), n);
});

test('env: masks secrets, keeps configuration readable', () => {
  const keep = [
    'TZ=Europe/Stockholm', 'BACKEND_URL=http://patch-tuesday-mcp:8000/mcp', 'PORT=8000',
    'OIDC_CONFIG_URL=https://auth.example.com/application/o/x/.well-known/openid-configuration',
    'DB_PASSWORD_FILE=/run/secrets/db', 'TOKEN_AUTH=true', 'CONFIG=/mnt/gluster01/alloy/Config01.alloy',
    'API_KEY=', 'NOVALUE',
  ];
  assert.deepEqual(redactEnv(keep), keep);
  assert.deepEqual(
    redactEnv([
      `PG_PASS=a=b c`, `ODDLY_NAMED=${SECRET}`, `DATABASE_URL=postgres://u:p@ss@db:5432/x`,
      `PING=https://hc.example.com/ping/${UUID}`,
    ]),
    [
      `PG_PASS=${MASK}`, `ODDLY_NAMED=${MASK}`, `DATABASE_URL=postgres://${MASK}@db:5432/x`,
      `PING=https://hc.example.com/ping/${MASK}`,
    ],
  );
});

test('known values are masked in bare text, plain words are not', () => {
  const known = secretsFromEnv([`X_TOKEN=abc123/def+45`, 'DB_PASS=teslamate']);
  assert.equal(redactText('got abc123/def+45 and abc123%2Fdef%2B45', known), `got ${MASK} and ${MASK}`);
  assert.equal(redactText('service teslamate started', known), 'service teslamate started');
});

test('text patterns', () => {
  const cases: Array<[string, string]> = [
    ['url=http://x/?token=hunter2', `url=http://x/?token=${MASK}`],
    ['password="two words" ok=1', `password=${MASK} ok=1`],
    ['{"apiKey": "hunter2", "a": "b"}', `{"apiKey": "${MASK}", "a": "b"}`],
    ['  password: hunter2\n  user: bob', `  password: ${MASK}\n  user: bob`],
    ['Authorization: Bearer abc123def456', `Authorization: ${MASK}`],
    ['sent Bearer abc123def456', `sent Bearer ${MASK}`],
    ['basic authentication enabled', 'basic authentication enabled'],
    ['a -----BEGIN PRIVATE KEY-----\nMII\n-----END PRIVATE KEY----- b', `a ${MASK} b`],
  ];
  for (const [input, expected] of cases) assert.equal(redactText(input), expected);
});

test('secrets inside URLs become known values', () => {
  const known = secretsFromEnv([
    'BACKEND_URL=https://example.com?token=Query-0nly%2FSecret&page=2',
    'DATABASE_DSN=postgres://alice:Correct-Password-123@db/app',
  ]);
  assert.equal(redactText('q Query-0nly/Secret p Correct-Password-123', known), `q ${MASK} p ${MASK}`);
});

test('free text without a telling name', () => {
  const cases: Array<[string, string]> = [
    ['login --password hunter2 --user bob', `login --password ${MASK} --user bob`],
    ['login --password "a b" x', `login --password ${MASK} x`],
    [`got ${SECRET}`, `got ${MASK}`],
    [`GET https://hc.example.com/ping/${UUID}?a=1`, `GET https://hc.example.com/ping/${MASK}?a=1`],
    ['TZ=x\nDB_PASS=ab cd\nPORT=1', `TZ=x\nDB_PASS=${MASK}\nPORT=1`],
    ['request Authorization: Basic dXNlcjpwYXNz', `request Authorization: ${MASK}`],
    ['sent Basic dXNlcjpwYXNz', `sent Basic ${MASK}`],
    ['sent Bearer abcdefghijklmnopqrst', `sent Bearer ${MASK}`],
  ];
  for (const [input, expected] of cases) assert.equal(redactText(input), expected);
  for (const plain of [
    `container ${'0a1b2c3d'.repeat(8)} started`, `request ${UUID} done`, `image@sha256:${'ab12'.repeat(16)}`,
    'OAuth2AuthenticationProvider ready', 'Bearer authentication required', '2026-12-30T10:05:05.123Z ok',
  ]) assert.equal(redactText(plain), plain);
});

test('digest, base64, URL query and numeric secrets', () => {
  const hash = '0123456789abcdef'.repeat(2);
  const cases: Array<[string, string]> = [
    ['login "--password=ab cd" x', `login "--password=${MASK}" x`],
    [`req Authorization: Digest username="alice", realm="a b", response="${hash}" 200`, `req Authorization: ${MASK}`],
    [`req: Authorization: Digest username = "alice", realm="a\\"b", response="${hash}"`, `req: Authorization: ${MASK}`],
    [`{"h":"Digest username=\\"alice\\", response=\\"${hash}\\""}`, `{"h":"Digest ${MASK}`],
    [`bob:${'r'.repeat(300)}:${hash}`, `bob:${'r'.repeat(300)}:${MASK}`],
    ['https://x/?id=abcdefgh123ijkl/MNOPQRST456UVWX/yzabcd789ef=&ok=1', `https://x/?id=${MASK}&ok=1`],
    [`https://x/?client=web#/reset/${UUID}`, `https://x/?client=web#/reset/${MASK}`],
    [`https://x/#/a?id=${UUID}`, `https://x/#/a?id=${MASK}`],
    [`bob:Bob's realm, north:${hash}`, `bob:Bob's realm, north:${MASK}`],
    [`GET https://x/?id=${hash}&ok=1`, `GET https://x/?id=${MASK}&ok=1`],
    ['got Ab9Cd8Ef7G+Hi6Jk5Lm4N/Op3Qrs2Tuv ok', `got ${MASK} ok`],
    [`- bob:my realm:${hash}`, `- bob:my realm:${MASK}`],
    ['{"pin": 1234, "port": 80}', `{"pin": "${MASK}", "port": 80}`],
  ];
  for (const [input, expected] of cases) assert.equal(redactText(input), expected);
  for (const plain of [
    'see https://github.com/rikardronnkvist/DockerSwarmMCP/actions/runs/52730265561',
    'open data/Media/Movies2024/TheMovie1080p/File01',
  ]) assert.equal(redactText(plain), plain);
  assert.deepEqual(
    redactDeep({ pin: 1234, port: 80, digestAuth: { users: [`bob:realm:${hash}`] } }),
    { pin: MASK, port: 80, digestAuth: { users: [MASK] } },
  );
});

test('percent-encoded query tokens become known values', () => {
  const hash = '0123456789abcdef'.repeat(2);
  const known = secretsFromEnv([`A_URL=https://x/?id=%30${hash.slice(1)}`]);
  assert.equal(redactText(`got ${hash}`, known), `got ${MASK}`);
});

test('command arguments keep their boundaries', () => {
  assert.deepEqual(redactArgs(['echo', '--token', 'Bearer', 'abcdefghijklmnopqrst', 'ok']), [
    'echo', '--token', MASK, MASK, 'ok',
  ]);
  assert.deepEqual(
    redactArgs(['login', '--password=ab cd', '--token', 'x y', '-u', 'bob', 'DB_PASS=a b', 'ls']),
    ['login', `--password=${MASK}`, '--token', MASK, '-u', 'bob', `DB_PASS=${MASK}`, 'ls'],
  );
});

test('labels and Traefik config', () => {
  const input = {
    'traefik.http.routers.my-token-app.rule': 'Host(`a.example.com`)',
    'traefik.http.middlewares.a.basicauth.users': 'admin:$apr1$x$y',
    'homepage.widget.key': 'hunter2',
    plugin: { bouncer: { crowdsecLapiKey: 'hunter2', enabled: true } },
    loadBalancer: { passHostHeader: true },
  };
  assert.deepEqual(redactDeep(input), {
    ...input,
    'traefik.http.middlewares.a.basicauth.users': MASK,
    'homepage.widget.key': MASK,
    plugin: { bouncer: { crowdsecLapiKey: MASK, enabled: true } },
  });
});

test('1 MB of text is handled quickly', () => {
  const start = Date.now();
  redactText('a-b.c_d'.repeat(150_000), [SECRET]);
  assert.ok(Date.now() - start < 5_000);
});

test('tools return no secrets end to end', async () => {
  const frame = (s: string) => {
    const head = Buffer.alloc(8);
    head[0] = 1;
    head.writeUInt32BE(Buffer.byteLength(s), 4);
    return Buffer.concat([head, Buffer.from(s)]);
  };
  const service = {
    ID: 'svc1',
    Spec: {
      Name: 'app',
      Labels: { note: `uses ${SECRET}` },
      TaskTemplate: { ContainerSpec: { Image: 'app:1', Env: [`APP_KEY=${SECRET}`, 'PORT=80'] } },
    },
  };
  const containerSecret = 'Container-0nly-Secret';
  const fake = http.createServer((req, res) => {
    const url = (req.url ?? '').replace(/^\/v[\d.]+/, '');
    const json = (body: unknown, code = 200) =>
      res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (url.startsWith('/info')) json({ Swarm: { LocalNodeState: 'active', ControlAvailable: true } });
    else if (url.startsWith('/services/app/logs')) res.end(frame(`boot ${SECRET}\n`));
    else if (url.startsWith('/services/big/logs')) {
      const line = `${'x'.repeat(99)}\n`;
      // The 1 MB limit falls inside the secret
      res.end(frame(`${line.repeat(9_999)}${'y'.repeat(82)} ${SECRET}\n`));
    } else if (url.startsWith('/services/edge/logs')) {
      // The 1 MB limit falls right after a complete line
      res.end(Buffer.concat([frame(`${'z'.repeat(999_991)}\n`), frame('next\n')]));
    } else if (url.startsWith('/services/app')) json(service);
    else if (url.startsWith('/services')) json([service]);
    else if (url.startsWith('/api/')) json({ m: { x: SECRET } });
    else if (url.startsWith('/containers/c1/json')) json({ Config: { Env: [`C_SECRET=${containerSecret}`] } });
    else if (url.startsWith('/containers/c2/json')) json({ Config: { Env: [`C_SECRET=${containerSecret}`] } });
    else if (url.startsWith('/containers/c2/exec')) json({ message: `cannot run ${containerSecret}` }, 500);
    else if (url.startsWith('/containers/c1/exec')) json({ Id: 'e1' }, 201);
    else if (url.startsWith('/exec/e1/start')) res.end(frame(`${SECRET} ${containerSecret}\n`));
    else if (url.startsWith('/exec/e1/json')) json({ ExitCode: 0 });
    else json({ message: `unexpected ${url}` }, 404);
  });
  await new Promise<void>(r => fake.listen(0, '127.0.0.1', r));
  const port = (fake.address() as AddressInfo).port;
  process.env['DOCKER_HOST'] = `tcp://127.0.0.1:${port}`;
  process.env['TRAEFIK_URL'] = `http://127.0.0.1:${port}`;
  process.env['ENABLE_CONTAINER_EXEC'] = 'true';

  const stderr: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((s: string) => (stderr.push(String(s)), true)) as typeof write;
  try {
    const { createMcpServer } = await import('../src/mcp/server.js');
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1' });
    await createMcpServer().connect(a);
    await client.connect(b);
    for (const [name, args] of [
      ['swarm_inspect_service', { service: 'app' }],
      ['swarm_service_logs', { service: 'app' }],
      ['traefik_read_config', {}],
      ['swarm_exec_container', { containerIdOrName: 'c1', command: ['echo', SECRET, containerSecret, 'Bearer', 'abc123def456', '--oauth2-bearer', 'abcdefghijklmnopqrst'] }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      const text = JSON.stringify(result);
      assert.ok(!result.isError, `${name}: ${text}`);
      assert.ok(text.includes(MASK), name);
      assert.ok(!text.includes(SECRET) && !text.includes(containerSecret), name);
    }
    const failed = await client.callTool({
      name: 'swarm_exec_container',
      arguments: { containerIdOrName: 'c2', command: ['ls'] },
    });
    assert.ok(failed.isError);
    assert.ok(JSON.stringify(failed).includes(`cannot run ${MASK}`));

    const big = JSON.stringify(
      await client.callTool({ name: 'swarm_service_logs', arguments: { service: 'big' } }),
    );
    assert.ok(big.includes('Output truncated'));
    assert.ok(!big.includes('yyy'), 'incomplete last line is dropped');
    const edge = JSON.stringify(
      await client.callTool({ name: 'swarm_service_logs', arguments: { service: 'edge' } }),
    );
    assert.ok(edge.includes('z'.repeat(999_991)), 'complete last line is kept');
    assert.ok(edge.includes('Output truncated') && !edge.includes('next'));
    await client.close();
  } finally {
    process.stderr.write = write;
    fake.closeAllConnections();
    fake.close();
  }
  const log = stderr.join('');
  assert.ok(log.includes('exec_container_command running'), 'command is logged');
  assert.ok(!log.includes(SECRET) && !log.includes(containerSecret), 'server log');
  assert.ok(!log.includes('abc123def456') && !log.includes('abcdefghijklmnopqrst'), 'bearer');
});
