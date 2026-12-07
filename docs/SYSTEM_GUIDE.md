# How the Homeostasis Simulator works

## What question does the simulator answer?

Imagine exercising in hot weather. Working muscles need oxygen, skin needs blood to shed heat, and kidneys need enough flow to maintain perfusion. Increasing one request can leave less capacity for another. The simulator asks what happens when five software controllers pursue those objectives with different levels of information and coordination. The same scenario can produce a lower peak temperature and more time below the muscle oxygen threshold. That trade-off is why the Compare screen shows several measurements.

There are two kinds of computation behind the site. A numerical model produces the trajectories and safety verdicts. An optional language model explains a completed run from selected measurements. The visitor can inspect a verdict, repeat a seeded simulation, or compare two modes without signing in or invoking a language model.

## Using and interpreting a simulation

Open **Simulate**, choose a situation, select a controller, and press **Start**. Follow the playback clock, blood-flow visualization, safety indicators, and event narration. Use **Compare** to change the controller while holding the situation fixed. For reproducible live runs, record the scenario settings, controller, allocator, topology, seed and code revision. The model represents a synthetic body and supports educational comparisons. Its thresholds and results have no validated clinical interpretation.

| UI mode | Controller | How the browser gets the run |
| --- | --- | --- |
| Passive | R0, baseline without reactive control | Live worker |
| Independent | R1, each organ reacts locally | Live worker |
| Communicating | R2, shared observations and independent allocation | Live worker |
| Cooperating | R2, shared observations and distributed flow negotiation using ADMM | Live worker |
| Predictive | R3, model predictive control | Saved standard run |
| Knowledge-aware | R4, predictive control with a knowledge-based guard | Saved standard run |

Five agents interact with a reduced-order physiological model. Muscle, skin and kidney flow compete for the available blood-flow budget. The engine advances the physical state, records a trajectory and computes metrics. The UI displays peak core temperature, minimum muscle oxygen margin, final water deficit and safety-rule outcomes. The five rules concern muscle oxygen, core temperature, kidney flow, recovery cooling and budget overspend. See the contract for exact evaluation intervals, units and thresholds. [Model contract](V3_MODEL_CONTRACT.md) · [Controller definitions](../web/v3/ui/modes.js)

### Following one decision through the model

1. **Sense.** The simulated body has a state. Every simulated second, controllers receive noisy local observations. For example, the respiratory controller sees arterial oxygen pressure and carbon dioxide, while the cardiovascular controller sees heart rate and muscle flow. The engine can record the actual state for later evaluation even when a controller cannot observe it.
2. **Estimate.** In communicating modes, the network topology determines which agents exchange messages. Consensus estimation combines local information into an estimate. An estimate still carries uncertainty; two agents agreeing does not establish that their estimate matches the actual state.
3. **Request and allocate.** The flow-owning agents request a flow in litres per minute and supply an urgency weight. In cooperating mode the distributed optimization algorithm, ADMM, reconciles those requests against the shared budget. This distinction matters: exchanging observations can improve estimates while leaving independent requests in conflict. Communicating and Cooperating both use R2, making their allocator the meaningful difference.
4. **Act and repeat.** The simulator applies the commands and advances the body. A commanded flow and the physiological flow can differ while the latter adjusts. Predictive control looks ahead over a model horizon; the knowledge-aware mode adds a guard on actions under uncertainty. Computationally expensive modes appear in the UI as recorded runs.
5. **Evaluate.** Signal temporal logic expresses requirements over time. S2 asks whether temperature stayed at or below 39 degrees Celsius throughout the trace. S4 asks whether temperature returned to 36.5 to 37.5 degrees Celsius within ten simulated minutes after exercise ended. Peak temperature alone cannot answer S4. In a scenario without an exercise end, the recovery verdict is inapplicable.

## Runtime architecture

```mermaid
flowchart LR
  Visitor[Browser] -->|HTML, modules, saved runs| Web[ECS Express Mode / Node]
  Visitor --> Worker[Browser simulation worker]
  Visitor -->|Sign in| Cognito[Cognito user pool]
  Visitor -->|Public configuration or authenticated explanation| API[API Gateway HTTP API]
  API --> Lambda[Python Lambda]
  Lambda -->|Reserve request| Limits[DynamoDB]
  Lambda -->|Explain selected metrics| Bedrock[Bedrock Nova Lite]
```

**Simulation.** Node serves the interface, ES modules, figures and saved runs. A module worker computes R0–R2 trajectories without blocking playback. The UI loads JSON assets for R3–R4 and reads precomputed figures for the study results page. Visitors can simulate and compare without AWS credentials. [Web server](../web/server.js) · [UI controller](../web/v3/ui/app_ui.js)

**Explanation.** In AWS, the server redirects `/aws-config.json` to the public API configuration endpoint. Selecting **Explain this run** opens Cognito sign-in using authorization code with PKCE. The browser sends a bounded summary of the selected run and an access token. API Gateway validates the JWT. Lambda checks membership in `Explainers`, validates the fields, and uses a conditional DynamoDB update to enforce five requests per user per calendar minute. Bedrock receives the summary and explanation instructions. The UI clears stale explanations when the selection changes. [Browser client](../web/v3/ui/explain.js) · [Lambda handler](../aws/function/handler.py)

| HTTP request | Expected result |
| --- | --- |
| `GET /` on the site | Simulator entry point |
| `GET /methods.md` on the site | Browser model contract |
| `GET /config` on the API | Public client ID, Cognito login URL and explanation URL |
| `POST /api/explain` on the API | JSON explanation for an authorized, valid request. Common responses include 401 for missing authentication, 403 for missing group membership, 400 for invalid metrics and 429 for the per-user limit. |

## Code and research map

| Location | Responsibility |
| --- | --- |
| [web/v3](../web/v3/) | Current model. Start in simulation for orchestration, environment for physiology, estimation for graph consensus, allocation for flow solving, control for predictive agents, and epistemic for knowledge and guards. |
| [web/v3/ui](../web/v3/ui/) and [demo](../web/v3/demo/) | Browser routes and controls, worker, plots, saved trajectories and study assets. |
| [web/tests](../web/tests/) and [aws/tests](../aws/tests/) | Node model, interface and HTTP regression tests; Python explanation-handler tests with mocked AWS clients. |
| [experiments](../web/v3/experiments/), [results](../results/) and [report](report/) | Batch experiment runner, outputs and research write-up. The study CLI supports run, aggregate, report and all stages, with output directory and worker-count options. |
| [Earlier browser contract](WEB_MODEL_CONTRACT.md) and [v3 milestones](V3_PROGRESS.md) | Earlier model semantics and the development history of v3. Model versions use different equations and metrics; record the version alongside results. |
| [infra](../infra/), [workflow](../.github/workflows/aws.yml) and [e2e](../e2e/) | Terraform, delivery orchestration and live browser and performance checks. The older SAM template and asset publisher under aws represent a separate deployment path. |

## Local development and Docker

Use Node 22 and run these commands from the repository root. The AWS-backed explanation path requires a deployed API and Cognito client. The simulator, bundled studies and model tests run locally.

```sh
npm --prefix web ci
npm --prefix web test
node web/server.js
```

Open `http://127.0.0.1:8080`. Use a separate terminal for backend tests. CI uses Python 3.13.

```sh
python -m pip install boto3
python -m unittest discover -s aws/tests
```

The [web image](../Dockerfile) uses Node 22 Alpine, runs as the unprivileged node user, listens on port 8080 and includes the methods document. The [explainer image](../aws/function/Dockerfile) uses the AWS Lambda Python 3.13 base and starts at `handler.handler`. Deployment builds Linux/amd64 images and publishes them to separate ECR repositories with immutable Git commit tags. On retries, it pulls an existing tag by digest for scanning. For a missing tag it builds, scans and publishes the local image. See the [README](../README.md#local-container-build) for build commands.

## Infrastructure ownership

Production resources use Sydney (`ap-southeast-2`). The [registry configuration](../infra/registry/main.tf) owns the web and explainer ECR repositories. The [application configuration](../infra/app/main.tf) owns the ECS cluster and Express Mode service, runtime IAM roles, log groups, Lambda, HTTP API, Cognito resources, DynamoDB rate-limit table and budget. Express Mode manages the web service's load balancing. Its scaling target is 60% average CPU with one to two tasks. Application outputs include `site_url` and `user_pool_id`.

The operator owns the `terraform-homeo` state bucket, deployment IAM user, and assumable deployment role. The two Terraform roots use separate state keys and native S3 locking. Application teardown deletes both image repositories and user-pool accounts. The state bucket and deployment identity remain available for recreation. The monthly USD 20 account-wide budget sends a notification at 80% of the budget. [Account setup and teardown](../README.md#aws-deployment)

### How a commit becomes a running service

A Dockerfile describes how to assemble an image. ECR stores that image. ECS starts a container from the web image and keeps a task available to answer HTTP requests. Lambda starts the explainer image on invocation and calls its Python handler with the API event. This matches two different workloads: serving a public application and occasionally explaining a completed run. Both images use the commit SHA as their tag so a release can be traced back to source.

Terraform describes the desired infrastructure. Its state maps repository resource addresses to real AWS identifiers. That mapping is why an interrupted deployment needs a new plan against the existing state. An S3 lock coordinates state writers; it does not grant permission to deploy. GitHub environment approval supplies the human decision. A saved plan carries that decision forward to the apply job, which consumes the reviewed operations. Separate registry and application states let the workflow create the image destinations first, publish the images, and then start the services that reference them.

Three runtime roles have different jobs. The ECS execution role allows image pulls and logging. The ECS infrastructure role allows Express Mode to manage supporting AWS infrastructure. The Lambda role writes logs, reserves a rate-limit slot and invokes the configured Bedrock model. A Cognito user token answers a separate question: whether this visitor may request an explanation. The browser receives public client configuration and never needs the deployment role.

## Manual release pipeline

Open **Actions → Homeostasis Simulator - DevSecOps → Run workflow** and select **feature/aws** for infrastructure runs. There are six selections, all off by default. BrowserStack, k6 and ZAP additionally require a successful deployment.

| Selection | What happens |
| --- | --- |
| Application tests | Installs web dependencies, runs Node and Python tests, and checks Terraform formatting and configuration validity. Results are advisory. |
| Security analysis | Runs the source, dependency, infrastructure and workflow checks below. Individual failures are reported and the remaining checks can run. |
| AWS infrastructure operation | Enables Terraform planning. Choose plan for preview only, apply for release, or destroy for teardown. |
| BrowserStack | After successful apply, opens the deployed simulator in Chrome on Windows 11 and verifies navigation from Simulate to Compare. |
| Grafana Cloud k6 | After successful apply, runs the homepage performance test from Grafana Cloud. Can run independently of BrowserStack. |
| ZAP passive baseline | Runs on the verified public URL after apply. Findings and scanner errors are advisory. HTML and JSON reports are attached to the workflow run for 14 days. |

For **apply**, reviewers inspect the registry and application plans, then approve the protected **production-approval** environment. Saved plans expire after three days. The build job applies the reviewed registry plan and publishes images. The deployment job applies the reviewed application plan, checks the homepage and public configuration, and verifies that an anonymous explanation request returns 401. Its verified site URL feeds the advisory post-deployment job. **Destroy** uses deletion plans and the same approval gate, then removes the application before the repositories. Build, publish, Terraform and deployment verification failures can stop a release. Inspect advisory step outcomes even when the workflow is green.

## GitHub integration settings

| Setting | Where and why |
| --- | --- |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Secrets available to the production jobs. The workflow uses them to assume the manually managed deployment role. |
| `BUDGET_ALERT_EMAIL` | Optional production variable overriding the workflow's default billing recipient. |
| `SONAR_ORGANIZATION`, `SONAR_PROJECTKEY`, `SONAR_TOKEN` | Repository secrets for the security job. For this CI integration, turn off Automatic Analysis in the SonarQube Cloud project's Administration → Analysis Method settings. |
| `BROWSERSTACK_USERNAME`, `BROWSERSTACK_ACCESS_KEY` | Secrets available to the production post-deployment job. Session status is recorded in BrowserStack Automate. |
| `K6_CLOUD_TOKEN`, `K6_CLOUD_STACK_ID`, `K6_CLOUD_PROJECT_ID` | Repository secrets for Grafana Cloud k6. The test targets the deployed URL passed by the workflow. |

## Scans, evidence and troubleshooting

| Coverage | Tools and evidence |
| --- | --- |
| Source and secrets | SonarQube Cloud, CodeQL, Semgrep and Gitleaks. Semgrep prints findings and writes SARIF; the security report artifact is retained for 14 days. |
| Dependencies | OSV Scanner, npm audit and pip-audit. The Python audit examines the installed runner environment. |
| Infrastructure and delivery | Checkov and Trivy configuration scan, TFLint, actionlint, zizmor and Hadolint. See each step's log and the advisory summary. |
| Container contents | Trivy checks high and critical findings with fixes available. Syft generates SPDX JSON SBOMs; the workflow retains the SBOM artifact for 30 days. |
| Live application | Deployment smoke checks, optional Selenium navigation, and optional k6 homepage traffic. k6 uses three virtual users for 30 seconds, with one second between iterations per user. Thresholds require all content/status checks to pass, under 1% failed requests, and p95 request duration below two seconds. These checks cover availability, navigation and HTTP performance. The optional ZAP baseline inspects the public site's HTTP responses. |

**Partial or stale apply.** Start a fresh run and review its plan against S3 state. If AWS created a service but Terraform proposes to create it again, check the live service and state address before approving. Import an existing unmanaged service into the initialized application state only after confirming its ARN and ownership. An unexpected replacement deserves review before approval.

**Explanation failure.** For 401, sign in again. For 403, verify the pool and group, then obtain a fresh token. For 429, retry in the next minute. For service errors, inspect the Lambda log group and verify Bedrock access and the runtime role. For website startup failures, inspect ECS service events and the web log group. The deployed logs are retained for 14 days.

**Missing test results.** Check the manual selections and whether apply succeeded. A skipped post-deployment job produces no external session. For a selected test, inspect the step log and the matching BrowserStack session or Grafana Cloud k6 project before interpreting a green deployment as a passing test.


## What the checks can tell you about a release

Consider a change to the Compare page. A Node test can exercise the code that calculates the comparison. CodeQL and Semgrep inspect source patterns and data flow. SonarQube Cloud records findings against the project and branch. OSV and the package audits look for known problems in dependencies. Checkov and TFLint inspect infrastructure definitions. None of these checks has yet observed the HTTP response that a visitor receives.

The image is a different unit of evidence. A base operating-system package may appear in the final image even when it appears nowhere in the JavaScript package manifest. Trivy examines image contents for known vulnerabilities. Syft records an inventory, called a software bill of materials (SBOM). A retry pulls an existing immutable ECR image by digest so its inventory corresponds to the bytes that will run.

After deployment, Selenium drives a browser and checks that a click actually opens Compare. k6 measures repeated homepage requests under a small concurrent workload. The smoke check verifies that an anonymous explanation request receives HTTP 401. A deployment might pass all three and still serve HTML without an expected security header. That is the type of runtime observation the ZAP baseline adds.

### OWASP ZAP and the post-deployment boundary

Select **Run ZAP passive baseline against the deployed site** together with deployment and the **apply** operation. ZAP runs in **Post-deployment tests** alongside the independently selectable BrowserStack and k6 steps. The deployment job produces the verified HTTPS site URL. The test job consumes that output directly, so selecting only ZAP as the post-deployment check works without BrowserStack or Grafana credentials.

The runner starts the official ZAP container. Its traditional spider follows public links for one minute; passive rules inspect the requests and responses the spider encounters. For example, a report can identify a missing response header and the URL that returned it. The workflow gives the scanner five minutes for startup and passive processing and imposes a fifteen-minute limit on the step. Coverage depends on the links the spider discovers. Hash-based UI navigation happens inside the browser, and authenticated Cognito sessions and Bedrock requests are outside this baseline's coverage.

Open the GitHub Actions run summary to see whether the baseline completed cleanly, returned findings, or encountered a scanner error. Download the **zap-baseline** artifact for the run and attempt. Open **baseline.html** to read the alerts and affected URLs; **baseline.json** carries the same scan's machine-readable results. Check the evidence and affected response before deciding whether to change application headers or deployment configuration. A missing report after a timeout means the scan supplied incomplete evidence. Findings and tool failures leave the deployed application available. [ZAP baseline behavior and exit codes](https://www.zaproxy.org/docs/docker/baseline-scan/)
