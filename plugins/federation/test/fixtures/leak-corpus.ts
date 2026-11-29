/**
 * A synthetic corpus of the leaks people actually paste into a thread: `.env` dumps, custom token assignments, JWTs,
 * PEM blocks, bearer headers, cloud key shapes and URLs carrying a password. Every value is fake (`EXAMPLE`, repeated
 * characters, `hunter2`): the corpus names shapes, it never holds a live credential.
 *
 * Two lists: `leakCorpus` says which fake value must not survive the redaction rules and what must stand in its place,
 * `cleanLines` says which ordinary prose and code must come out untouched. `test/redaction-corpus.test.ts` runs both
 * through the rules `redaction.preview` applies.
 */

export interface LeakCase {
  /** The shape in words, printed when it survives: what a reader of a failure needs to know. */
  readonly shape: string
  /** The text as it arrives from a paste. */
  readonly text: string
  /** Every fake value that must not survive. */
  readonly secrets: ReadonlyArray<string>
  /** What the rules must leave in its place. */
  readonly markers: ReadonlyArray<string>
}

export const leakCorpus: ReadonlyArray<LeakCase> = [
  {
    shape: '.env dump: DATABASE_URL with a password in the URL, and a *_PASSWORD assignment',
    text: ['DATABASE_URL=postgres://app:hunter2@db.internal:5432/app', 'SMTP_PASSWORD=correcthorsebatterystaple', 'LOG_LEVEL=info'].join('\n'),
    secrets: ['hunter2', 'correcthorsebatterystaple'],
    markers: ['[redacted:userinfo]', '[redacted:secret]'],
  },
  {
    shape: 'custom *_KEY= assignment (a vendor key, no known prefix)',
    text: 'ACME_KEY=exampleacmekey0123456789',
    secrets: ['exampleacmekey0123456789'],
    markers: ['ACME_KEY=[redacted:secret]'],
  },
  {
    shape: '*_KEY= assignment on a service that also names the key',
    text: 'AZURE_STORAGE_KEY=examplestoragekey0123456789',
    secrets: ['examplestoragekey0123456789'],
    markers: ['AZURE_STORAGE_KEY=[redacted:secret]'],
  },
  {
    shape: 'custom *_TOKEN= assignment',
    text: 'DEPLOY_TOKEN=exampletoken0123456789',
    secrets: ['exampletoken0123456789'],
    markers: ['DEPLOY_TOKEN=[redacted:secret]'],
  },
  {
    shape: '*_SECRET= assignment in double quotes',
    text: 'SESSION_SECRET="examplesessionsecret"',
    secrets: ['examplesessionsecret'],
    markers: ['SESSION_SECRET=[redacted:secret]'],
  },
  {
    shape: 'JWT',
    text: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJFWEFNUExFLVVTRVIifQ.EXAMPLEsignatureEXAMPLE',
    secrets: ['eyJzdWIiOiJFWEFNUExFLVVTRVIifQ'],
    markers: ['[redacted:jwt]'],
  },
  {
    shape: 'PEM block (OpenSSH private key)',
    text: ['-----BEGIN OPENSSH PRIVATE KEY-----', 'EXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLE', '-----END OPENSSH PRIVATE KEY-----'].join('\n'),
    secrets: ['EXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLE'],
    markers: ['[redacted:private-key]'],
  },
  {
    shape: 'bearer header',
    text: 'Authorization: Bearer EXAMPLEtokenEXAMPLE0123456789',
    secrets: ['EXAMPLEtokenEXAMPLE0123456789'],
    markers: ['[redacted:bearer]'],
  },
  {
    shape: 'AWS access key id',
    text: 'aws_access_key_id = AKIAIOSFODNN7EXAMPLE',
    secrets: ['AKIAIOSFODNN7EXAMPLE'],
    markers: ['[redacted:aws-access-key]'],
  },
  {
    shape: 'Google API key',
    text: 'GOOGLE_MAPS=AIzaSyEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLE',
    secrets: ['AIzaSyEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLE'],
    markers: ['[redacted:google-api-key]'],
  },
  {
    shape: 'OpenAI project key',
    text: 'sk-proj-EXAMPLEEXAMPLEEXAMPLEEXAMPLE',
    secrets: ['sk-proj-EXAMPLEEXAMPLEEXAMPLEEXAMPLE'],
    markers: ['[redacted:openai-key]'],
  },
  {
    shape: 'Anthropic key',
    text: 'sk-ant-api03-EXAMPLEEXAMPLEEXAMPLEEXAMPLE',
    secrets: ['sk-ant-api03-EXAMPLEEXAMPLEEXAMPLEEXAMPLE'],
    markers: ['[redacted:anthropic-key]'],
  },
  {
    shape: 'GitHub token',
    text: 'ghp_EXAMPLEEXAMPLEEXAMPLE0123456789',
    secrets: ['ghp_EXAMPLEEXAMPLEEXAMPLE0123456789'],
    markers: ['[redacted:github-token]'],
  },
  {
    shape: 'GitLab personal access token',
    text: 'glpat-EXAMPLEEXAMPLEEXAMPLE0123',
    secrets: ['glpat-EXAMPLEEXAMPLEEXAMPLE0123'],
    markers: ['[redacted:gitlab-token]'],
  },
  {
    shape: 'Stripe secret key',
    text: 'Stripe key: sk_live_EXAMPLEEXAMPLE0123456789',
    secrets: ['sk_live_EXAMPLEEXAMPLE0123456789'],
    markers: ['[redacted:stripe-key]'],
  },
  {
    shape: 'Slack bot token',
    text: 'xoxb-EXAMPLEEXAMPLE-EXAMPLEEXAMPLE',
    secrets: ['xoxb-EXAMPLEEXAMPLE-EXAMPLEEXAMPLE'],
    markers: ['[redacted:slack-token]'],
  },
  {
    shape: 'clone URL with a password',
    text: 'git clone https://exampleuser:EXAMPLEpassword@git.example.com/org/repo.git',
    secrets: ['EXAMPLEpassword'],
    markers: ['[redacted:userinfo]@git.example.com'],
  },
  {
    shape: 'connection URL with a password and no user',
    text: 'REDIS_URL=redis://:EXAMPLEpass@cache.internal:6379/0',
    secrets: ['EXAMPLEpass'],
    markers: ['[redacted:userinfo]@cache.internal'],
  },
]

/** Ordinary text: prose, docs links, code without a host port password or a shaped key. */
export const cleanLines: ReadonlyArray<string> = [
  'git clone https://github.com/example/repo.git',
  'curl http://localhost:8080/health',
  'See https://example.com/docs/authentication for the setup guide.',
  'The API returns a JWT; the client keeps it in memory for the length of the session.',
  'Set TOKEN_TTL to 3600 to expire tokens after an hour.',
  'STRIPE_KEY is read from the installation file, never from the environment.',
  'The AIza prefix identifies a Google API key; the rest of the string is random.',
  'AKIA is the prefix of an AWS access key id.',
  'The client sends a Bearer token obtained from the vault.',
  'example_key = "not-a-real-value"',
  'pip install scikit-learn requests',
  "const response = await fetch(url, { method: 'POST' })",
]
