# QA tools

Work in progress. Five local tools run the same test on several platforms, record it and compare the result with what was expected. The formats are in [contract.ts](../src/qa/contract.ts).

| Tool           | Job                                                                                |
| -------------- | ---------------------------------------------------------------------------------- |
| `qa_app_add`   | Register an app at an exact revision and how to open it with synthetic data.       |
| `qa_case_save` | Validate and save a case with steps, data and expected values.                     |
| `qa_run`       | Run cases on targets in the background. Repeat an earlier run on another revision. |
| `qa_report`    | Read the grid, failures, platform differences and videos.                          |
| `qa_compare`   | Compare a run before and after a fix, with both videos aligned by step.            |

They run on the developer's computer through a CLI and a local stdio MCP server. An app definition contains commands to run, so never expose these tools on the shared hosted service.

Apps under test stay outside this repository. Phone profiles in a desktop browser are labeled `browser-emulation`. A missing video makes the evidence incomplete.
