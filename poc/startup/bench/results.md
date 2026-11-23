| Variant                                                | Command      | Mode    | Runs | Min ms | Median ms | p95 ms | Peak RSS MB (median) |
| ------------------------------------------------------ | ------------ | ------- | ---: | -----: | --------: | -----: | -------------------: |
| probe: empty .ts file (node floor)                     | -            | warm    |   30 |   55.4 |      67.2 |   84.5 |                 66.4 |
| probe: import 'effect/Effect'                          | -            | warm    |   30 |   94.8 |     125.7 |  211.7 |                 83.1 |
| probe: import 'effect' (barrel)                        | -            | warm    |   30 |  198.8 |     256.2 |  368.0 |                115.5 |
| probe: import '@maocode/kernel'                        | -            | warm    |   30 |  218.0 |     247.7 |  326.9 |                120.0 |
| probe: import + build kernel with threads plugin       | -            | warm    |   30 |  212.1 |     252.4 |  470.5 |                121.8 |
| node src/cli.ts (type stripping)                       | ops          | cold    |   30 |  209.9 |     234.0 |  299.9 |                124.5 |
| node src/cli.ts (type stripping)                       | ops          | warm    |   30 |  236.2 |     358.5 |  866.6 |                123.9 |
| node src/cli.ts (type stripping)                       | threads list | cold    |   30 |  242.6 |     323.8 |  756.1 |                125.5 |
| node src/cli.ts (type stripping)                       | threads list | warm    |   30 |  327.8 |     434.6 |  799.0 |                125.5 |
| node src/cli.ts + NODE_COMPILE_CACHE                   | ops          | cold    |   30 |  299.2 |     406.6 |  765.7 |                126.3 |
| node src/cli.ts + NODE_COMPILE_CACHE                   | ops          | warm    |   30 |  185.1 |     271.3 |  427.1 |                 95.1 |
| node src/cli.ts + NODE_COMPILE_CACHE                   | threads list | cold    |   30 |  351.6 |     553.2 |  740.3 |                127.5 |
| node src/cli.ts + NODE_COMPILE_CACHE                   | threads list | warm    |   30 |  169.4 |     214.7 |  455.3 |                 96.5 |
| node dist/mao.mjs (rolldown, minified)                 | ops          | install |   30 |   56.5 |      70.9 |  104.6 |                 50.5 |
| node dist/mao.mjs (rolldown, minified)                 | ops          | cold    |   30 |   61.6 |      73.0 |  166.8 |                 50.4 |
| node dist/mao.mjs (rolldown, minified)                 | ops          | warm    |   30 |   40.4 |      64.5 |  171.4 |                 50.4 |
| node dist/mao.mjs (rolldown, minified)                 | threads list | install |   30 |   41.3 |      58.4 |   73.3 |                 52.0 |
| node dist/mao.mjs (rolldown, minified)                 | threads list | cold    |   30 |   44.9 |      58.0 |  128.2 |                 51.9 |
| node dist/mao.mjs (rolldown, minified)                 | threads list | warm    |   30 |   45.6 |      57.3 |  122.9 |                 51.8 |
| node dist/mao-cached.mjs (bundle + enableCompileCache) | ops          | cold    |   30 |   38.8 |      50.5 |   67.8 |                 51.2 |
| node dist/mao-cached.mjs (bundle + enableCompileCache) | ops          | warm    |   30 |   41.4 |      53.0 |   77.3 |                 48.7 |
| node dist/mao-cached.mjs (bundle + enableCompileCache) | threads list | cold    |   30 |   51.7 |      71.9 |  122.3 |                 52.7 |
| node dist/mao-cached.mjs (bundle + enableCompileCache) | threads list | warm    |   30 |   39.0 |      45.8 |   64.5 |                 50.1 |
| bun dist/mao.mjs (bun runtime)                         | ops          | install |   30 |   43.1 |      58.3 |  142.9 |                 26.5 |
| bun dist/mao.mjs (bun runtime)                         | ops          | cold    |   30 |   32.7 |      44.4 |   62.8 |                 22.9 |
| bun dist/mao.mjs (bun runtime)                         | ops          | warm    |   30 |   30.6 |      38.9 |   55.5 |                 22.9 |
| bun dist/mao.mjs (bun runtime)                         | threads list | install |   30 |   34.3 |      39.4 |   57.8 |                 27.1 |
| bun dist/mao.mjs (bun runtime)                         | threads list | cold    |   30 |   27.7 |      29.9 |   34.9 |                 23.7 |
| bun dist/mao.mjs (bun runtime)                         | threads list | warm    |   30 |   26.9 |      29.4 |   40.0 |                 23.7 |
| bun build --compile                                    | ops          | install |   30 |  527.1 |     563.1 |  648.1 |                 22.3 |
| bun build --compile                                    | ops          | cold    |   30 |   24.1 |      27.1 |   42.2 |                 22.3 |
| bun build --compile                                    | ops          | warm    |   30 |   26.0 |      27.3 |   52.0 |                 22.3 |
| bun build --compile                                    | threads list | install |   30 |  524.2 |     568.7 |  680.5 |                 22.7 |
| bun build --compile                                    | threads list | cold    |   30 |   23.7 |      29.1 |   68.4 |                 23.2 |
| bun build --compile                                    | threads list | warm    |   30 |   27.0 |      31.3 |   48.2 |                 23.2 |
| bun build --compile --bytecode                         | ops          | install |   30 |  537.6 |     562.3 |  654.2 |                 22.8 |
| bun build --compile --bytecode                         | ops          | cold    |   30 |   15.6 |      18.1 |   24.8 |                 22.8 |
| bun build --compile --bytecode                         | ops          | warm    |   30 |   18.3 |      19.8 |   24.0 |                 22.8 |
| bun build --compile --bytecode                         | threads list | install |   30 |  532.7 |     560.2 |  681.6 |                 23.0 |
| bun build --compile --bytecode                         | threads list | cold    |   30 |   18.2 |      21.6 |   33.2 |                 23.5 |
| bun build --compile --bytecode                         | threads list | warm    |   30 |   17.0 |      20.6 |   28.0 |                 23.4 |
