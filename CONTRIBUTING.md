# Contributing to BridgeCLI · 參與開發

[繁體中文](#參與開發) · [English](#english) · [Windows / WSL2](docs/windows-testing.md) · [AI instructions](AGENTS.md)

## 參與開發

只想回報問題也可以。[填寫錯誤回報](https://github.com/sam85510/bridgecli/issues/new?template=bug.yml)前，先查[現有問題](https://github.com/sam85510/bridgecli/issues)和[修改提案](https://github.com/sam85510/bridgecli/pulls)，包括已關閉、已合併的項目。遇到相同問題，補充你的環境和重現結果即可。公開內容請遮掉帳號、私人路徑、憑證和對話。請勿公開尚未修補的安全漏洞或可利用細節。

**要請 AI 幫忙，可以直接貼下面這段。**

> 請讀 https://github.com/sam85510/bridgecli 的 AGENTS.md、CONTRIBUTING.md 和 docs/windows-testing.md。在我的 WSL2 環境依清單實測，先查包含已結案的 Issues 和 PR。若已有人修好，告訴我連結和驗證結果。若仍有問題，在獨立分支修正並補測試。列出修改前後結果、未測項目和 PR 草稿，等我確認後才推到我的 Fork 並向原專案 main 提交 PR。不要自動合併、代為登入或上傳私人資料。

1. 在 GitHub 建立自己的 [Fork](https://github.com/sam85510/bridgecli/fork)。用下面的指令建立新工作目錄，保留原本使用中的安裝。Windows 請在 Ubuntu 內操作。
2. 一個問題開一個分支。先重現，再修正，記下修正前後的差異。依下方清單跑測試。[Windows 實測表](docs/windows-testing.md)可複製到 PR。
3. 確認只包含本次修改，推到自己的 Fork。開啟 PR，目標選 `sam85510/bridgecli` 的 `main`。GitHub 會帶入範本。附上結果、限制、相關 Issue 和其他平台的影響。維護者審查後才決定是否合併。

## English

Search [issues](https://github.com/sam85510/bridgecli/issues) and [PRs](https://github.com/sam85510/bridgecli/pulls), including closed items. Verify an existing fix before proposing another. You can [file a bug](https://github.com/sam85510/bridgecli/issues/new?template=bug.yml) without writing code. Keep security vulnerabilities private. Remove credentials, account names, private paths, transcripts and personal details from all submissions.

[Fork the project](https://github.com/sam85510/bridgecli/fork), then work in a separate checkout. On Windows use an Ubuntu shell in WSL2. Replace YOUR_LOGIN with your GitHub username. Keep one problem per branch. Reproduce it, add a regression case and record the result before and after the change. AI assistants should follow [AGENTS.md](AGENTS.md).

## 建立工作分支 / Start a branch

把 YOUR_LOGIN 換成自己的 GitHub 使用者名稱。已有開發用 Fork 和本機副本時，先確認 origin 指向自己的 Fork、upstream 指向原專案，從 fetch 那行開始。

```sh
cd ~
git clone https://github.com/YOUR_LOGIN/bridgecli.git bridgecli-dev
cd bridgecli-dev
git remote add upstream https://github.com/sam85510/bridgecli.git
git fetch upstream main
git switch -c fix/wsl-terminal upstream/main --no-track
```

## 測試 / Checks

Run from the repository root. The first group works with Node.js 22 on Windows, Linux and macOS. No provider sign-in is needed.

```sh
node --check server.mjs
node --check cli-versions.mjs
node --test tests/read-paths.test.mjs tests/usage-extra.test.mjs
```

在 WSL2、Linux 或 macOS 加跑以下測試。These use fake CLIs and a temporary tmux socket.

```sh
node --test tests/cli-versions.test.mjs tests/other-models.test.mjs
bash tests/terminal-smoke.sh
```

Mac changes also need `bash mac/test.sh` and `BRIDGECLI_SIGN_IDENTITY=- bash mac/build.sh` on macOS with Xcode or its command line tools. For other changes, run the relevant tests in `tests/` and describe any missing coverage.

## 送出修改 / Submit a pull request

檢查差異後，把 FILE 換成本次要提交的檔案。Review each file before staging. Replace FILE with the changed paths. Push only to your fork.

```sh
git status --short
git diff
git add -- FILE
git diff --cached --check
git diff --cached
git commit -m "Fix terminal behavior on WSL2"
git push -u origin HEAD
```

[Open a pull request](https://github.com/sam85510/bridgecli/compare) from the fork branch into `sam85510/bridgecli:main`. Include the environment, reproduction, fix, test results and remaining risks. Use English or Traditional Chinese. A maintainer may need to approve a first-time contributor's workflow. Passing checks does not merge the PR.

[自動測試結果 / Check runs](https://github.com/sam85510/bridgecli/actions/workflows/compatibility.yml) · [Windows testing checklist](docs/windows-testing.md)
