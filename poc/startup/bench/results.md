| Variant                                                | Command      | Mode    | Runs | Min ms | Median ms | p95 ms | Peak RSS MB (median) |
| ------------------------------------------------------ | ------------ | ------- | ---: | -----: | --------: | -----: | -------------------: |
| probe: empty .ts file (node floor)                     | -            | warm    |   30 |   56.3 |      61.3 |   70.6 |                 66.5 |
| probe: import 'effect/Effect'                          | -            | warm    |   30 |   89.2 |      94.7 |  103.5 |                 83.1 |
| probe: import 'effect' (barrel)                        | -            | warm    |   30 |  181.6 |     197.1 |  278.8 |                115.6 |
| probe: import '@maocode/kernel'                        | -            | warm    |   30 |  202.2 |     236.0 |  357.9 |                120.2 |
| probe: import + build kernel with threads plugin       | -            | warm    |   30 |  205.4 |     220.0 |  267.9 |                122.0 |
| node src/cli.ts (type stripping)                       | ops          | cold    |   30 |  217.3 |     235.9 |  289.1 |                128.2 |
| node src/cli.ts (type stripping)                       | ops          | warm    |   30 |  214.7 |     246.1 |  351.3 |                127.8 |
| node src/cli.ts (type stripping)                       | threads list | cold    |   30 |  234.8 |     246.0 |  284.3 |                130.5 |
| node src/cli.ts (type stripping)                       | threads list | warm    |   30 |  224.8 |     237.0 |  271.7 |                130.3 |
| node src/cli.ts + NODE_COMPILE_CACHE                   | ops          | cold    |   30 |  293.6 |     317.3 |  408.9 |                129.7 |
| node src/cli.ts + NODE_COMPILE_CACHE                   | ops          | warm    |   30 |  157.3 |     171.7 |  247.9 |                 99.0 |
| node src/cli.ts + NODE_COMPILE_CACHE                   | threads list | cold    |   30 |  302.6 |     332.9 |  447.9 |                132.9 |
| node src/cli.ts + NODE_COMPILE_CACHE                   | threads list | warm    |   30 |  164.0 |     176.6 |  209.7 |                100.9 |
| node dist/mao.mjs (rolldown, minified)                 | ops          | install |   30 |   54.1 |      59.6 |   72.4 |                 55.0 |
| node dist/mao.mjs (rolldown, minified)                 | ops          | cold    |   30 |   51.9 |      56.0 |   63.4 |                 55.0 |
| node dist/mao.mjs (rolldown, minified)                 | ops          | warm    |   30 |   53.3 |      57.5 |   81.8 |                 55.1 |
| node dist/mao.mjs (rolldown, minified)                 | threads list | install |   30 |   57.3 |      62.3 |   76.2 |                 56.6 |
| node dist/mao.mjs (rolldown, minified)                 | threads list | cold    |   30 |   57.7 |      60.5 |   71.8 |                 56.5 |
| node dist/mao.mjs (rolldown, minified)                 | threads list | warm    |   30 |   54.9 |      60.2 |   66.9 |                 56.5 |
| node dist/mao-cached.mjs (bundle + enableCompileCache) | ops          | cold    |   30 |   55.7 |      59.8 |   70.2 |                 56.5 |
| node dist/mao-cached.mjs (bundle + enableCompileCache) | ops          | warm    |   30 |   48.5 |      52.0 |   58.1 |                 52.2 |
| node dist/mao-cached.mjs (bundle + enableCompileCache) | threads list | cold    |   30 |   59.2 |      64.3 |  126.5 |                 57.8 |
| node dist/mao-cached.mjs (bundle + enableCompileCache) | threads list | warm    |   30 |   50.8 |      55.1 |   61.4 |                 53.5 |
| bun dist/mao-bun.mjs (bun runtime)                     | ops          | install |   30 |   51.3 |      58.9 |  130.4 |                 32.5 |
| bun dist/mao-bun.mjs (bun runtime)                     | ops          | cold    |   30 |   42.4 |      46.7 |   54.2 |                 29.4 |
| bun dist/mao-bun.mjs (bun runtime)                     | ops          | warm    |   30 |   43.7 |      54.5 |   60.9 |                 29.4 |
| bun dist/mao-bun.mjs (bun runtime)                     | threads list | install |   30 |   54.3 |      59.4 |   69.8 |                 34.1 |
| bun dist/mao-bun.mjs (bun runtime)                     | threads list | cold    |   30 |   45.2 |      51.3 |   61.2 |                 31.0 |
| bun dist/mao-bun.mjs (bun runtime)                     | threads list | warm    |   30 |   44.3 |      48.4 |   57.2 |                 30.9 |
| bun build --compile                                    | ops          | install |   30 |  643.4 |     676.4 |  750.8 |                 28.8 |
| bun build --compile                                    | ops          | cold    |   30 |   36.8 |      44.2 |   70.2 |                 28.8 |
| bun build --compile                                    | ops          | warm    |   30 |   39.4 |      43.1 |   48.9 |                 28.8 |
| bun build --compile                                    | threads list | install |   30 |  641.0 |     666.0 |  736.6 |                 30.8 |
| bun build --compile                                    | threads list | cold    |   30 |   42.9 |      47.5 |   61.7 |                 30.8 |
| bun build --compile                                    | threads list | warm    |   30 |   41.6 |      46.8 |   57.3 |                 30.7 |
| bun build --compile --bytecode                         | ops          | install |   30 |  650.3 |     680.5 |  758.8 |                 29.6 |
| bun build --compile --bytecode                         | ops          | cold    |   30 |   25.2 |      28.3 |   39.3 |                 29.5 |
| bun build --compile --bytecode                         | ops          | warm    |   30 |   25.3 |      27.6 |   30.1 |                 29.5 |
| bun build --compile --bytecode                         | threads list | install |   30 |  670.3 |     690.2 |  752.8 |                 31.1 |
| bun build --compile --bytecode                         | threads list | cold    |   30 |   27.1 |      31.1 |   37.4 |                 31.1 |
| bun build --compile --bytecode                         | threads list | warm    |   30 |   25.4 |      28.0 |   34.3 |                 31.0 |
