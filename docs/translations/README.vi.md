<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Môi trường thuần terminal dành cho các agent lập trình AI ngay trong các kho git của riêng bạn (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="trang web mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="phiên bản npm" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="trạng thái quy trình phát hành" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="giấy phép Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="số sao GitHub" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
</p>

<p align="center">
  <a href="../../README.md">English</a> |
  <a href="README.zh-CN.md">简体中文</a> |
  <a href="README.zh-TW.md">繁體中文</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.it.md">Italiano</a> |
  <a href="README.da.md">Dansk</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.pl.md">Polski</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.bs.md">Bosanski</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.no.md">Norsk</a> |
  <a href="README.pt-BR.md">Português (Brasil)</a> |
  <a href="README.th.md">ไทย</a> |
  <a href="README.tr.md">Türkçe</a> |
  <a href="README.uk.md">Українська</a> |
  <a href="README.bn.md">বাংলা</a> |
  <a href="README.el.md">Ελληνικά</a> |
  <a href="README.vi.md">Tiếng Việt</a>
</p>

Agent đọc và chỉnh sửa tệp, chạy lệnh shell, chạy từng bước các bài kiểm thử, sử dụng trình gỡ lỗi và kiểm tra kết quả. Bạn chọn nhà cung cấp mô hình, mô hình và những việc agent được phép làm. Phiên mới được cho biết phiên trước kết thúc như thế nào và yêu cầu cuối cùng của phiên đó là gì, đồng thời đọc các quy tắc đã ghim của bạn; `/handoff` kết thúc một phiên bằng một ghi chú cho phiên tiếp theo rồi khởi động phiên đó.

![Tìm kiếm cấu trúc đã tìm thấy 3 lệnh gọi console.log theo cấu trúc cú pháp trong 3 tệp và chỉnh sửa cấu trúc đã viết lại chúng thành logger.debug ở chế độ chạy thử (dry run) rồi áp dụng thay đổi](../media/syntax-search-edit-clean.gif)

Mercury là mã nguồn mở theo Apache License 2.0. Các SDK trong [sdk/](../../sdk/) và [sdk-py/](../../sdk-py/) cũng vậy.

## Cài đặt

Các gói phát hành cho Mac Apple silicon và Intel, Linux x64 và arm64, Windows x64 và arm64 đều đi kèm Node và ripgrep (thứ duy nhất bạn cần cài riêng là `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Để chạy một gói Windows mà không cần cài đặt, hãy giải nén và chạy `mercury\mercury.exe` từ PowerShell hoặc Command Prompt. Gói này cũng chứa `mercury.cmd` và `mercury.ps1`.

Các địa chỉ cài đặt lưu số lượt yêu cầu script ước lượng theo nguồn và theo ngày UTC (không đếm số lần cài đặt hoàn tất). Bộ đếm không lưu bất kỳ địa chỉ IP, chuỗi user-agent hay cookie nào. Mở một terminal mới (hoặc chạy dòng `export PATH=…` từ kết quả in ra của script cài đặt), rồi kiểm tra bằng `mercury --version`. Chạy `mercury` trong một kho git. Đọc [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) và [AGENTS.md](../../AGENTS.md) để biết về `mercury update`, xác minh bản phát hành, yêu cầu hệ thống và build từ mã nguồn.

## Bên trong có gì

- **Nhà cung cấp mô hình, `/llmhost` và `/localsetup`:** duy trì đăng nhập đồng thời với mọi nhà cung cấp — 24 họ nhà cung cấp (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), các máy chủ dùng khóa API và cách đăng nhập được liệt kê trong [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts), hoặc trọng số cục bộ/tự host của riêng bạn — và đổi mô hình ngay giữa cuộc trò chuyện; các phiên mới mặc định dùng nhà cung cấp bạn kết nối gần nhất. Các máy chủ chỉ dùng một khóa API riêng sẽ xuất hiện trong `/model` dưới dạng `compat/<id>/<model>` ngay khi khóa của chúng được đặt trong `/logins` hoặc qua biến môi trường tương ứng. Thuê hoặc tự host trọng số bằng `/llmhost` và `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), kết nối Ollama, LM Studio, vLLM hoặc llama.cpp bằng `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)), và xem [docs/ENGINES.md](../ENGINES.md) về đăng nhập và định tuyến.
- **Vòng làm việc hằng ngày, Session Manager và crewmate:** khởi chạy tương tác sẽ mở màn hình chính (New Session, Continue Last Session sau khi đã có lịch sử phiên, Logins/Keys, Session Manager, Boot Menu chứa MCPs & Skills và Agents cho phiên tiếp theo, và Profiles; dùng `/health`, `/schedule` và `/sessions` bên trong cuộc trò chuyện); chạy nhiều phiên song song trên `/concourse` và giao việc cho các crewmate đa nhà cung cấp (`Crewmate`) trong các bản checkout `git worktree` cách ly kèm cơ chế khóa tạm thời (lease) tệp dự án ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **Headless CLI và runner JSON-RPC:** chạy các prompt một lần với `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`), hoặc chạy các phiên nhiều lượt qua stdio bằng `mercury runner` cùng các SDK TypeScript và Python ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Bộ nhớ dự án RAG lai Mneme:** embedding ngữ nghĩa BGE 118 MB chạy trên thiết bị (`bge-base-en-v1.5`, đóng gói sẵn trong mọi gói phát hành, biên dịch cho từng nền tảng) kết hợp với xếp hạng từ BM25, theo dõi trích dẫn, các quy tắc đã ghim giữ nguyên văn, kiểm tra mâu thuẫn, ghi chú bàn giao giữa các phiên và đồ thị trên trình duyệt qua `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST 57 ngôn ngữ, DAP debugger và ô `Eval`:** chỉnh sửa nhiều tệp có điểm neo (anchor) ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), điều hướng LSP và thao tác refactor có xem trước ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), tìm kiếm và viết lại bằng tree-sitter cho 57 ngôn ngữ ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), chạy từng bước qua Debug Adapter Protocol cho các bài kiểm thử Python, JS/TS, Go và Rust đang lỗi ([docs/DEBUGGER.md](../DEBUGGER.md)), cùng các ô mã Python và JavaScript giữ nguyên trạng thái kèm các ví dụ mẫu trên trình duyệt ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` không cần khóa và `WebFetch` xuất markdown:** duyệt theo tầng qua tìm kiếm tích hợp sẵn của nhà cung cấp, khóa Brave hoặc Tavily, các API chính thức (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG và DuckDuckGo không cần khóa, đồng thời đọc các trang công khai dưới dạng markdown trong giới hạn 38.000 ký tự mỗi lần gọi ([docs/ENGINES.md](../ENGINES.md)).
- **Điều khiển máy tính, giọng nói Whisper, Saturn, video và cầu nối trình soạn thảo:** điều khiển giao diện desktop với `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), nhập giọng nói Whisper trên thiết bị với `/voice` ([docs/VOICE.md](../VOICE.md)), lịch chạy định kỳ hoặc một lần với `/schedule` ([docs/SATURN.md](../SATURN.md)), tạo video MiniMax ([docs/VIDEO.md](../VIDEO.md)), cùng cầu nối cho VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) và [Aseprite](../ASEPRITE-BRIDGE.md).

[docs/README.md](../README.md) liệt kê toàn bộ tài liệu ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Lệnh slash

`/help` hiển thị các lệnh tương tác bạn có thể dùng và `/palette` tìm kiếm chúng (`MERCURY_SAMPLES=1` bổ sung `/samples` dưới nhóm `current work`):

| Nhóm | Lệnh |
| --- | --- |
| current work | `/run` `/runs` `/workbench` `/diff` `/goal` |
| crew & delegation | `/agents` `/crewmates` `/crew` `/swarm` `/swarmchat` `/general` `/team` `/whisper` `/daemon` `/schedule` `/seats` `/kill` `/unkill` |
| session & context | `/clear` `/compact` `/context` `/rewind` `/sessions` `/concourse` `/rename` `/title` `/export` `/copy` `/usage` `/restart` |
| memory & goals | `/memory` |
| model & effort | `/model` `/effort` `/submodels` `/advise` `/codemode` `/caching` `/copyedit` |
| git & review | `/review` `/audit` |
| health & introspection | `/health` `/verify` `/trace` `/capabilities` `/lsp` |
| config & setup | `/config` `/jev` `/localsetup` `/llmhost` `/cloud` `/imagesetup` `/permissions` `/hooks` `/mcp` `/extensions` `/skills` `/browser` `/orient` `/keybindings` `/keys` `/vim` `/mouse` `/keysetup` `/bootmenu` `/voice` |
| appearance & cockpit | `/appearance` `/critter` `/palette` `/zen` `/browse` |
| account & app | `/logins` `/logout` `/accounts` `/defaultprovider` `/update-notes` `/feedback` `/help` `/exit` |

| Lệnh | Mô tả |
| --- | --- |
| `/imagesetup` | Thiết lập các mô hình hình ảnh và video cục bộ. |
| `/llmhost` | Chọn một mô hình để thuê từ Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda hoặc DigitalOcean. Hoặc chạy trên chính máy của bạn. Hoặc kết nối với một máy chủ có sẵn. |
| `/cloud` | Chạy CI của dự án này hoặc một agent Mercury trên máy Linux bạn thuê hoặc sở hữu, và nhận lại kết quả. Khóa mô hình và thông tin đăng nhập vẫn ở trên máy tính này. |
| `/restart` | Chuyển cuộc trò chuyện này sang bản build Mercury đã cài đặt (dừng các tiến trình theo dõi (watch) đang chạy và các shell nền). |
| `/mcp` | Kiểm tra các máy chủ, đăng nhập, xem công cụ và tham số của từng máy chủ. Kết nối lại, hoặc bật/tắt một máy chủ cho cuộc trò chuyện này. |

## Tác giả

Phát triển bởi **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Báo cáo sự cố

Để gửi báo cáo nhanh (hệ điều hành, bạn đã làm gì, điều gì bị lỗi, không cần health dump), hãy dùng [biểu mẫu dành cho người thử nghiệm](https://mercury-cli.ai/report) hoặc `/bug --short <what you tried>` trong Mercury. Chạy `/bug <what happened>` để xem trước và gửi báo cáo đầy đủ bằng GitHub CLI (`gh`) đã đăng nhập, hoặc mở một issue kèm kết quả `--version`, hệ điều hành, terminal, các bước tái hiện và `mercury health --json` (`node dist/mercury.mjs health --json` đối với bản build từ mã nguồn). Với các vấn đề bảo mật, vui lòng báo cáo riêng tư qua tab Security của kho mã ([SECURITY.md](../../SECURITY.md)). Về pull request và các bước kiểm tra, hãy xem [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Giấy phép

Mercury CLI được cấp phép theo Apache License 2.0 (`Apache-2.0`). Xem [LICENSE.md](../../LICENSE.md). Các SDK TypeScript và Python được cấp phép theo cùng giấy phép ([sdk/LICENSE](../../sdk/LICENSE) và [sdk-py/LICENSE](../../sdk-py/LICENSE)).

Việc sử dụng tên và nhãn hiệu Mercury tuân theo [chính sách nhãn hiệu](../../TRADEMARKS.md).
Các giấy phép của bên thứ ba đi kèm được liệt kê trong
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
