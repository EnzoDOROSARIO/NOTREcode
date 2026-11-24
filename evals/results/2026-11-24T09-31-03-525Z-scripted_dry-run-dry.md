# Eval: scripted/dry-run (dry run)

Started 2026-11-24T09:31:03.525Z. Dry run: scripted model, tokens estimated at 4 characters per token, costed at DeepSeek chat prices; it checks the pipeline, not a model.

| mode     | success | avg input tokens | avg output tokens | total cost | avg wall ms | avg model calls | avg tool calls | avg operations |
| -------- | ------- | ---------------- | ----------------- | ---------- | ----------- | --------------- | -------------- | -------------- |
| tools    | 8/8     | 7,764            | 310               | $0.0184    | 184         | 4.0             | 13.5           | 13.5           |
| codemode | 8/8     | 4,489            | 151               | $0.0106    | 250         | 2.0             | 1.0            | 13.5           |

| task                      | mode     | result | input tokens | output tokens | cost    | wall ms | model calls | tool calls | operations | detail                           |
| ------------------------- | -------- | ------ | ------------ | ------------- | ------- | ------- | ----------- | ---------- | ---------- | -------------------------------- |
| rename-function           | tools    | pass   | 6,443        | 218           | $0.0019 | 84      | 4           | 9          | 9          | renamed in 4 files               |
| rename-function           | codemode | pass   | 4,362        | 108           | $0.0013 | 128     | 2           | 1          | 9          | renamed in 4 files               |
| fix-failing-test          | tools    | pass   | 7,207        | 110           | $0.0021 | 1,163   | 5           | 4          | 4          | the test passes                  |
| fix-failing-test          | codemode | pass   | 4,317        | 145           | $0.0013 | 1,221   | 2           | 1          | 4          | the test passes                  |
| replace-deprecated-logger | tools    | pass   | 7,907        | 455           | $0.0024 | 42      | 4           | 13         | 13         | 6 files, 12 calls                |
| replace-deprecated-logger | codemode | pass   | 4,529        | 174           | $0.0013 | 95      | 2           | 1          | 13         | 6 files, 12 calls                |
| todo-report               | tools    | pass   | 5,520        | 194           | $0.0016 | 22      | 3           | 2          | 2          | 19 files, 49 TODOs               |
| todo-report               | codemode | pass   | 4,346        | 127           | $0.0013 | 118     | 2           | 1          | 2          | 19 files, 49 TODOs               |
| revenue-by-customer       | tools    | pass   | 14,287       | 556           | $0.0042 | 52      | 4           | 33         | 33         | 5 customers, top globex          |
| revenue-by-customer       | codemode | pass   | 4,922        | 270           | $0.0015 | 116     | 2           | 1          | 33         | 5 customers, top globex          |
| largest-module            | tools    | pass   | 7,536        | 296           | $0.0022 | 35      | 4           | 17         | 17         | lib/part-03.js                   |
| largest-module            | codemode | pass   | 4,461        | 110           | $0.0013 | 111     | 2           | 1          | 17         | lib/part-03.js                   |
| bump-version              | tools    | pass   | 5,857        | 187           | $0.0017 | 29      | 4           | 9          | 9          | 4 files bumped, changelog kept   |
| bump-version              | codemode | pass   | 4,361        | 110           | $0.0013 | 107     | 2           | 1          | 9          | 4 files bumped, changelog kept   |
| license-headers           | tools    | pass   | 7,352        | 461           | $0.0023 | 41      | 4           | 21         | 21         | 12 files have exactly one header |
| license-headers           | codemode | pass   | 4,615        | 161           | $0.0014 | 107     | 2           | 1          | 21         | 12 files have exactly one header |
