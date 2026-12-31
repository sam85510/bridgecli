# BridgeCLI · 使用手冊

[首頁](../README.zh-TW.md) · [English](guide.md)

[版本](#版本) · [功能](#功能) · [需要什麼](#需要什麼) · [安裝與啟動](#安裝與啟動) · [手機連線](#手機連線) · [建議用法](#建議用法) · [選用功能](#選用功能) · [Mac App（v0.5.0 Beta）](#mac) · [Windows：用 WSL2（v0.1.0 Beta，還沒實測）](#windows) · [macOS 權限](#macos-權限) · [安全](#安全) · [授權](#授權)

用手機網頁管理電腦上跑在 `tmux` 裡的 Claude Code、Codex、Gemini（Antigravity）CLI 對話。

> 網頁有繁體中文和英文，照瀏覽器的語言自動選；要換：設定 → 顯示方式 → 語言。

## 版本

全部都是 **Beta**（測試版），可能有沒修到的地方；CLI 自己的終端機留著當備用。

| 編號 | 版本 | 狀態 | 目前測到哪 |
|---|---|---|---|
| 1 | 網頁版（伺服器＋手機網頁） | **v0.12.0 Beta** | 作者每天在 macOS 上用。在 macOS 上自動測試通過。「乾淨電腦安裝」檢查：有裝 Claude Code 的最近一次在 v0.9.9 跑，只裝 Codex 的在 v0.9.5 跑。Linux 沒有固定在測。 |
| 2 | Mac App | **v0.5.0 Beta** | 一個原生視窗開網頁、背景小幫手、macOS 系統通知、瀏海膠囊（動態島，左右切換對話）、設定頁「供應商」。能從原始碼建起來（有沒有 Apple Development 憑證都可以），離線測試通過。實際使用時間還短；重開機後背景小幫手會不會自己把伺服器開起來，還沒測。 |
| 3 | Windows（WSL2） | **v0.1.0 Beta** | **還沒實測。** 下面的步驟是在 WSL2 裡照 Linux 方式裝。 |

## 功能

- **拖曳側欄**　桌面版拖動清單和聊天室中間的分隔線，放開後記住寬度。連續移動時，每幀只處理最後的位置。
- **等待補測**　額度不足時按「知道了」，同一家、同一版本的等待提醒就會收起。背景仍會重試，若測試失敗仍會通知。
- **斷線後自動補送**：在既有對話裡送一般訊息時，如果連不上電腦，還沒送到的會存在這台裝置的瀏覽器裡，連上後自動送出。斜線指令超過 15 秒沒送出，就不自動補送，會先請你確認。超過 7 天沒送出就停止自動補送。要清掉，到「設定 → 其他 → 待送的話」按「清除」。清除網站資料也會刪掉這些訊息。
- **左滑收起對話**：手機、平板在清單上把對話往左滑，按「收起」，或繼續往左滑一大段再放手。對話會先從清單拿掉，5 秒內按「復原」就會留著，過了才送出收起。5 秒內再收別的對話會重新倒數，「復原」會一次還原這幾個。倒數中切到別的 App 或分頁、關掉網頁，會直接送出收起，不能復原。清單上顯示還在做事的對話會先問你；倒數中才開始做事的，會放回清單、不收。只能在電腦 App 裡關的對話（有鎖頭）左滑不會出現「收起」。
- **一次處理很多個對話**：按清單上方的「選取」，點選對話，或點已展開的分區標題，選那一區列出來的對話，再一次收起、置頂或移到別的分區。選到的（排程不算）都已置頂時，按鈕會變成「取消置頂」。有鎖頭的對話不會被收起，排程不會被置頂。電腦也可以按住 ⌘ 或 Ctrl 點對話開始選，按住 Shift 選一整段，按 Esc 離開。
- **圖片放大**：點開對話裡的圖，兩指撐開或點兩下放大，放大後可以拖著看，再點兩下還原。電腦用滑鼠點兩下放大或還原，按住左鍵拖著看。
- **切回來先顯示上次的畫面**：手機、平板的系統收掉背景頁面後，回來要重新載入。這時會先顯示上次的清單；剛才開著的對話會先顯示最近的訊息，最多 40 則，連上電腦後再更新。空間不夠時只存清單，或不存。這些內容存在這台裝置的瀏覽器裡（電腦的瀏覽器也會存），重新載入時已超過 12 小時的就不顯示。登入失效時，要等網頁收到電腦的回覆才會清掉，在那之前可能看得到上次的內容。清除網站資料也會刪掉。
- **往右滑回清單**：手機上在對話頁任何地方往右滑，就回到對話清單。
- **繁體中文或英文**：網頁、按鈕、通知都有兩種語言。對話內容、對話標題、你自己取的名字照原文，不翻。還是中文的：Mac App 自己的視窗和系統通知，還有 BridgeCLI 送給 AI 的指示（例如「繼續」、換家時的交接文字）。
- **兩種看法**：對話（讀 CLI 自己的對話存檔）和 CLI（直接看 `tmux` 終端機畫面，可按 Esc、Enter、方向鍵、Tab）。
- **開新對話**：選帳號和工作資料夾，在電腦的 `tmux` 裡開一個新對話。
- **接回舊對話**：從歷史紀錄接著做。關掉的對話，輸入框換成一顆「接回這個對話」，打到一半的字會留著。Claude 問要不要從摘要接著做時，可以自動幫你選（設定檔 `claude.resumeChoice`：`summary` 摘要／`full` 完整／`off` 不自動，預設摘要）。
- **建議下一句**：Claude 輸入列出現灰色建議時，輸入框上方多一顆按鈕，點了只填進去、不送出。只支援 Claude。
- **/exit 前先問**：從對話畫面送出一整句 `/exit` 或 `/quit` 前會先問一次，不會不小心關掉對話（在 CLI 畫面直接打不會攔）。
- **多帳號**：設定 → 帳號登入，可以從網頁加另一個 Claude 帳號。預設跟第一個帳號共用記憶、規則、技能（`projects`、`agents`、`commands`、`skills`，有的話再加 `CLAUDE.md`、`settings.json`、`hooks`、`plugins`、`output-styles`、`rules`）；登入資料和額度各自一份。Codex 和 Gemini（Antigravity 的 `agy`）也能加第二、第三個帳號：設定 → 帳號登入 →「加一個帳號」，選 Codex 或 Gemini、取個名字，再按新那一列的**登入**。每個帳號在資料夾（`~/.bridgecli/accounts/<id>`）裡有自己的一份，登入、用量、對話清單各自分開，開新對話和換家都選得到。Codex 帳號用自己的 `CODEX_HOME`，登入走 `codex login --device-auth`（手機也能登）。Gemini 帳號開 `agy` 時把 `HOME` 換成帳號資料夾、登入權杖存成那裡的檔案（`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`），所以不會動到你第一個 Gemini 存在 macOS 鑰匙圈的登入；帳號資料夾會連回家目錄其他東西，`~/...` 路徑照樣能用。原本第一個 Codex／Gemini 帳號完全不變。
- **排程**：指定時間跑一次、每天或每週，可選權限模式。
- **語音輸入**：可選手機內建語音辨識（Web Speech API），或電腦上的語音模型（選用，見下面）。
- **推播通知**：對話做完、在問你、或在等你允許時跳通知。
- **上傳檔案**：手機傳檔案到電腦（上限 30 MB），在對話裡引用。
- **終端機開的也看得到**：在一般終端機用 `bridgecli-run` 開的對話，手機也看得到。
- **用量條**：頁面上方顯示 Claude 額度（5 小時／每週）和 Codex 額度。點用量圓環，再按「用量明細」。
- **用量明細**：看最近 7、30 或 90 天每天用多少、幾點用最多、各模型和各資料夾占比，還有一整年的熱力圖，可以存成圖片。點某一天、某個時段、某個模型或資料夾，其他圖會跟著篩選。Claude、Codex、Gemini 各看各的（單位不同，不加總）。「很燒的對話」列出用最多的對話，閒著的可以直接按壓縮。沒有標題的對話，查得到時會顯示資料夾名和第一句交代。數字來自各工具存在電腦上的對話紀錄；Gemini 可能比額度頁算的少。
- **額度恢復後自動接續**：對話因為 Claude 或 Codex 額度用完而停下時，BridgeCLI 會在確認額度恢復後，試著送一次「繼續」；對話要還停在原地、內容沒有變動才會送。**預設是開的**，會直接用到你的額度，不會再問。要關：設定 → 顯示方式 → 額度恢復後自動接續。
- **Claude in Chrome**：裝了 Claude in Chrome 擴充，手機開的對話自動帶 `--chrome`。
- **右上角選單設定自動壓縮**：在 Claude 對話右上角的小選單，可以開關自動壓縮、設定什麼時候壓縮（自動、200K、350K、500K、1M）。開關改的是這個帳號的 Claude Code 設定檔，用同一份設定檔的對話（包括電腦上開的）都會一起改；選單上會寫清楚影響哪些帳號，改之前會先備份設定檔（留最近 20 份）。壓縮時機是送 `/autocompact` 給對話，改的是目前這個模型；對話正在跑時，要等它閒下來才會改。關掉自動壓縮後，對話滿了會停住，要自己按壓縮。
- **從主視窗交接**：在主要的 Claude 視窗（桌面 App 或終端機）寫一張交接單，到 BridgeCLI 選別的帳號、Codex 或 Gemini 接手，結論自動傳回主視窗（選用，見下面）。
- **新增與解綁帳號**：新增 Codex 或 Gemini 時，由你登入、確認條款。程式會試開對話，Chrome 未接通會另外提示。解綁會移除 BridgeCLI 的帳號登記，保留本機登入和對話。確認前請先查看使用該帳號的排程。
- **做到一半換家，同一個畫面接著聊**：對話做到一半，換別的帳號、Codex 或 Gemini 接著做。換之前先列出兩邊哪裡不一樣（權限模式、工具），確認後由另一家接手，較早的訊息可能會節錄。從舊連結也能回到接手後的聊天室。新的那段接在同一個畫面的分隔線下面，清單上兩段算同一列。
- **分區與收起對話**　從聊天室新增對話時會預選目前分區，換帳號也會保留分區。收起聊天室會一併停止換帳號前仍開著的工作階段，其他聊天室共用的部分會保留。可以從「新增 → 舊對話」重開。
- **回到最新**　重新開啟聊天室時會顯示最新訊息。往上翻閱後，按右下角的「↓ 回到最新」就能直接回到底部。
- **對話右上角的兩層選單**：每個對話都能換家。Claude 對話還有模型、思考深度（`/effort`）、自動壓縮（開關和時機）。Codex、Gemini 對話列出各自 CLI 回報的模型和思考深度，讀不到清單時會提示「在 CLI 選」；點「手動壓縮」會送出 `/compact`；自動壓縮時機可選預設、200K、350K、500K（沒有「關」），改了要重開那個對話才生效。
- **主帳號哪一家都可以**：設定 → 帳號 → 主帳號，選一個帳號（Claude、Codex、Gemini 都可以），開新對話、排程預設用它，帳號清單排第一（用量列看得到額度的也排第一）（設定檔 `mainAccountId`）。
- **設定分四類**：顯示方式、快速鍵、帳號、其他。電腦版分類在左邊，手機版是上方分頁。
- **共編連結**（預設關）：把一頁的連結給別人，對方點一塊、打字說要改什麼，由你電腦上的 AI 直接改。[怎麼打開](#共編連結)
- **回報問題**：設定 → 其他 → 回報問題，打一句話，可以附一張截圖（手機從相簿選，電腦可以直接貼上）。手機會把回報送到跑 BridgeCLI 的那台電腦，存在那裡，並附上當下伺服器狀況的摘要。BridgeCLI 不會把回報轉給開發者或任何外部服務。
- **電腦狀況**（只有 macOS）：標題旁有一顆 CPU 小膠囊，滑過去（手機點一下）看 CPU、GPU、RAM、Swap、硬碟剩多少、Load、電池。有資源快滿時會多一個「處理」按鈕，點開看細節：記憶體壓力（跟「活動監視器」同一個等級）、硬碟、伺服器反應時間、每個對話吃多少記憶體、最近 24 小時曲線（伺服器開著時才有紀錄）。不想看可以在設定關掉。
- **CLI 版本檢查**：每天查一次 Claude Code、Codex、Gemini 有沒有新版，網頁顯示怎麼升（不會自己升）。裝著的版本一變，就用那一家的一個帳號送一句測試，會用到一點點額度，沒回應就提醒你。不想要可以在設定檔寫 `"versions": { "check": false }` 關掉。
- **Codex 改名跟著變**：在 Codex CLI 裡改了對話名字，清單也會換成新名字。
- **釘選訊息和網址**：對話裡的訊息可以釘選；對話裡出現過的網址收在連結鈕裡，網頁可以釘給全部對話或只釘這個對話。
- **重開機後接回**：電腦重開前 BridgeCLI 開著的對話，會標「睡著」留在清單上，用同一段對話接回來（會一個一個自動接回，或打字送出時接回）。

## 需要什麼

- macOS 或 Linux
- Node.js **18 以上**（程式用到 top-level `await`、`Object.hasOwn`、`Array.prototype.findLast`；建議 Node 20 LTS）。不用 `npm install`，沒有相依套件。
- `tmux`
- 下面的 CLI **至少裝一家**，並在一般終端機**登入過一次**：
  - Claude Code（`claude`）
  - Codex（`codex`）
  - Gemini：用 Antigravity CLI（預設指令 `agy`）

  **只裝 Codex 也能用：**開對話、打字、在用量條看 Codex 額度、有另外裝別家時也能換家過去。**從主視窗交接**只支援 Claude 的主視窗，要有 Claude Code 才能用。全部都還是 Beta。
- 選用：`bin/bridgecli` 小指令要 `python3`。
- `bin/` 裡其他小指令只要 `sh` 和 `node`。

## 安裝與啟動

```sh
git clone https://github.com/sam85510/bridgecli.git bridgecli
cd bridgecli
# 照下面寫一份 config.json，或直接用內建預設值
node server.mjs
```

伺服器只聽 **`http://127.0.0.1:3100`**（只限本機）。先在同一台電腦打開確認能用。

裝好、用得順手的話，歡迎在這個 GitHub 頁面右上角按顆 ⭐，讓更多人找得到。

### 設定檔

- 預設讀 `server.mjs` 旁邊的 `config.json`；沒有這個檔就用內建預設值。
- 設 `BRIDGE_CONFIG=/path/to/config.json` 可改讀別的檔（檔案一定要存在）。
- `BRIDGE_PORT` 可蓋過 `server.port`；`BRIDGE_PASSWORD` 是預設的密碼環境變數（`auth.passwordEnv`）。
- 路徑可用 `~/` 開頭；相對路徑以 `server.mjs` 所在資料夾為準。
- 執行時的資料（標題、釘選、排程、上傳檔、推播金鑰）放在 `dataDir`，預設 `~/.bridgecli`。
- 「加帳號」會把新帳號寫回設定檔，設定檔要可以寫。

最小的 `config.json` 範例和其他欄位預設值，見[設定範例與欄位表](guide.md#config-file)（欄位名稱相同）。

Codex、Gemini 的指令在 `PATH` 找得到就自動出現；設 `"enabled": false` 可隱藏。

| 設定 | 預設 | 說明 |
|---|---|---|
| `claude.autoRemoteControl` | `false` | 設 `true`：換家、叫醒、重開後接回的 Claude 對話，原本開著遠端控制（`/remote-control`）的會自動再打開一次；設 `true` 時，管理視窗（`notify.managerTitle`）不管原本有沒有開都會打開；畫面上已經開著就不送 |
| `mainAccountId` | `null` | 主帳號，哪一家都可以（Claude、Codex、Gemini 的帳號代號）：開新對話、排程預設用它，帳號清單排第一（用量列看得到額度的也排第一），交接單不派給它。`null`＝照舊用 Claude 預設帳號（`claude.defaultAccountId`）。網頁「設定 → 帳號 → 主帳號」選的優先 |

### 設定密碼

先在啟動伺服器的終端機按 Ctrl+C 停止。用文字編輯器建立私人檔案 `~/.bridgecli/password.txt`，第一行只寫一組新的隨機密碼。執行 `chmod 600 ~/.bridgecli/password.txt` 限制讀取權限。

在 `server.mjs` 旁的 `config.json` 加入以下設定。已有設定檔就合併到原本的 `auth`，保留其他欄位。

```json
{ "auth": { "passwordFile": "~/.bridgecli/password.txt" } }
```

重新執行 `node server.mjs`。若看到讀取密碼檔失敗的警告，請先檢查路徑和權限。

## 手機連線

手機要用 **HTTPS** 網址打開，才能加到主畫面、收通知、用麥克風。建議電腦和手機都裝 [Tailscale](https://tailscale.com/)。讓 `node server.mjs` 繼續執行，在電腦上另開一個終端機執行下列指令。

```sh
tailscale serve --bg --https=443 http://localhost:3100
tailscale serve status        # 會顯示 https://<機器名>.<tailnet>.ts.net 網址
```

手機打開那個 `https://…ts.net` 網址，輸入密碼登入。

也可以讓指定的 Tailscale 帳號免密碼：`tailscale serve` 會帶 `Tailscale-User-Login` 標頭，列在 `auth.tailscaleAllowedLogins`（或 `auth.tailscaleLoginsFile` 一行一個）的帳號直接放行。

**不要用 `tailscale funnel` 或任何方法把這個連接埠開到公開網路。** 進得來的人就能在你的終端機打字。

## 建議用法

### 開一個管理視窗

留一個 Claude 對話當「管理視窗」，標題取個好認的字，例如「管理」。把標題裡的一段字寫進設定：

```json
{ "notify": { "managerTitle": "管理" } }
```

之後出了這些事，BridgeCLI 會自動傳一則「【BridgeCLI 自動回報】」給管理視窗，讓它去查，不用你自己貼錯誤訊息：

- 網頁出錯（手機或電腦都算）。
- 開新對話失敗，或開了 90 秒還沒好。訊息裡會附上你原本打的全文，字不會弄丟。
- BridgeCLI 或角色機有新版（見下面）。

同一件事一小時只通知一次。`managerTitle` 留空就不通知。

### 角色機（選裝）

[角色機入門包](https://github.com/sam85510/role-machine-starter)讓 Claude 換視窗也不失憶：視窗標題有 emoji 和號碼、自動分區、開工讀筆記、收工記日誌。在 BridgeCLI 的「設定 → 角色機（選裝）→ 幫我裝」，會開一個 Claude 對話，先講會改什麼，你說好才裝。

### 自動檢查更新

BridgeCLI 每 12 小時到 GitHub 看一次 BridgeCLI 和角色機入門包有沒有新版，有的話頁面上方會出現一條提示，寫怎麼更新：

- 用 `git clone` 裝的 BridgeCLI：跑 `git -C <資料夾> pull`，再重開 BridgeCLI。
- 角色機：在任一個 Claude 對話打「幫我更新角色機」。

不想檢查，到「設定 → 自動檢查更新」關掉，或在設定檔寫 `"updates": { "check": false }`。只讀這兩個公開專案的最新版本，不會上傳你的檔案或對話。

## 選用功能

### 電腦上的語音模型

`stt.python` 指向裝好模型套件的 Python。用哪支程式看 `stt.model` 的名字：

| `stt.model` 含有 | 程式 | 要裝 |
|---|---|---|
| `whisper` | `stt/worker_whisper.py` | `mlx_whisper`（Apple Silicon） |
| `paraformer` | `stt/worker_paraformer.py` | `funasr`、`soundfile`、`numpy`；用 macOS 的 `afconvert` |
| 其他（預設 Nemotron） | `stt/worker.py` | `torch`、`transformers`、`soundfile`、`numpy`，`PATH` 上要有 `ffmpeg` |

`opencc` 選裝（把結果轉成繁體）。模型下載到 Hugging Face／ModelScope 快取，有設 `stt.modelDir` 就放那裡。見[語音模型設定](guide.md#computer-speech-model)。

模型可以放外接碟；碟沒接時，網頁會說明是外接碟沒接，並改用手機內建語音。模型第一次用時才載入，閒置 `idleMinutes` 分鐘後自動關掉。

實際測過的模型名稱：`nvidia/nemotron-3.5-asr-streaming-0.6b`（`worker.py`）、`mlx-community/whisper-large-v3-turbo`（`worker_whisper.py`）、`paraformer-zh`（`worker_paraformer.py`）。

### 推播通知

不用自己產生金鑰。`push.enabled` 不是 `false` 且有 `push/sw.js` 時，伺服器第一次啟動會自動產生 VAPID 金鑰（`<dataDir>/push/push-keys.json`，權限 600），手機的訂閱存在同資料夾的 `push-subs.json`（`push.dataDir` 可改位置）。在手機網頁上打開通知即可（要 HTTPS；iPhone 要先加到主畫面）。

### 開機自動啟動

一個指令裝好（macOS 用 LaunchAgent，Linux 用 `systemd --user`），程式停掉會自己重開：

```sh
node bin/bridgecli-service.mjs install     # 現在就開，以後每次登入都開
node bin/bridgecli-service.mjs status
node bin/bridgecli-service.mjs uninstall
node bin/bridgecli-service.mjs install --print   # 只印出要寫的檔，不動任何東西
```

有用 `BRIDGE_PASSWORD`、`BRIDGE_CONFIG` 的話，在設好這兩個的終端機裡跑 `install`，會一起寫進服務檔（權限 600）。紀錄在 `~/.bridgecli/server.log`。Linux 要登出後還繼續跑，再打 `loginctl enable-linger $USER`。

### 終端機開的對話也在手機上看

網頁開的對話本來就在 `tmux` 裡。自己在一般終端機開的，改用 `bin/bridgecli-run` 開，手機就看得到：每個對話有自己的小 `tmux`（名字 `bridgecli-run-…`），用起來跟一般終端機一樣，CLI 結束就關掉。見[終端機設定](guide.md#see-terminal-sessions-on-the-phone)（加 `alias claude='bridgecli-run claude'`）。單次不要包：`BRIDGECLI_NO_TMUX=1`。沒裝 `tmux` 就直接跑。

### 共編連結

讓別人用打字的方式改你的一頁。預設是關的。

**要先有**：這台電腦上登入好的 Claude Code，以及接好的 Tailscale（[手機連線](#手機連線)）。對方要在你的 Tailscale 網路裡，或你在 Tailscale 把這台電腦分享給他。

1. 打開「設定 → 其他 → **共編連結**」。
2. 到「**頁面**」打開一頁，按上面的連結鈕，連結就複製好了。
3. 把連結傳給對方。對方打開後按「**修改**」，打字說要改什麼，再按「**送出**」。要指定某一塊，先按「**選位置**」，再點頁面上那一塊。

只想停掉一頁：打開那頁，按「**修改**」，再按「**關閉共編**」。把設定關掉，給出去的連結會全部作廢，再打開也不會恢復。

**能做和不能做的**

- 修改用的是**你的** AI 額度。拿連結的人每人每小時最多 20 筆，全部的人合計 60 筆，這兩個上限不管你自己。有好幾個 Claude 帳號時，用設定檔 `claude.defaultAccountId` 那個，不能用就換第一個能用的，不看「主帳號」設定。
- 只有電腦上有原檔、沒用到 Claude 資料庫的頁能共編。其他頁點開會直接到 claude.ai，沒有連結圖示。
- AI 改的是那一頁的暫存複本，只能用讀檔和改檔兩種工具。改成功、而且中途沒有別人動過原檔，才會換掉原檔。
- 每次改之前，舊的那版會存在資料夾的 `page-edits` 裡。最新一次修改可以復原，之後檔案又被改過就不行。拿連結的人可以復原彼此改的，不能復原你改的。
- 拿連結的人看得到這一頁最近 8 筆修改紀錄，包括你打的要求和名字，分享之前的也算。
- 頁面用到的圖、樣式和影音，拿連結的人也打得開。有人用連結改過之後，才新加進頁面的檔案只有你看得到。要讓大家看到，發布成新的一頁再分享。
- 改的是你電腦上的檔。claude.ai 上的同一頁不會跟著變；在原本的對話重新發布，可能會蓋掉這些修改。

**連結只給信任的人。** 拿到連結、又能用 Tailscale 連到這台電腦的人，都能看和改那一頁，也能加進打開時會執行的程式。頁面跟 BridgeCLI 是隔開的，但還是可能出現誤導人的內容，要拿去別的地方公開前先看過。用標籤（tag）登記的 Tailscale 裝置沒有使用者身分，打不開連結。

想指定模型，在設定檔寫 `"pageShare": { "model": "<模型名>" }`。沒寫就用那個帳號自己的預設模型。

### 用量條

`usage.sources` 留空時自己找：

- **Codex**：讀 Codex 自己的紀錄（`~/.codex/sessions`），不用設定。
- **Claude**：Claude Code 會把額度交給狀態列。在每個帳號的 `settings.json` 把 `statusLine` 指到 `bin/bridgecli-statusline.mjs`（見[設定範例](guide.md#usage-bar)）。原本有狀態列的，用 `bridgecli-statusline.mjs -- 原本的指令` 串起來。Claude 對話下一次回覆後就有數字（只有訂閱方案有）。

### Claude in Chrome

裝了 Claude in Chrome 擴充，手機開的 Claude 對話會自動帶 `--chrome`，可以用你的瀏覽器。不要的話設 `"claude": { "chrome": false }`（`true` 是一律帶）。

### 共用 Chrome（Playwright 擴充）

設定檔寫 `"browser": { "shared": { "enabled": true, "profile": "Default" } }`，並在那個 Chrome 使用者設定檔（人員）裝 [Playwright MCP Bridge](https://chromewebstore.google.com/detail/playwright-mcp-bridge/mmlmfjhmonkocbjadbfplnigmagldckm) 擴充，每個帳號（Claude、Codex、Gemini）都會接上同一個 `shared-chrome` 瀏覽器工具。不要的帳號可以在 設定 → 帳號登入 → 共用 Chrome 個別關掉。

Codex、Gemini 每次連 Chrome 都要核准。選用「讓 Claude 用 Chrome 不再每次問」時，程式會從 Chrome 讀出連線碼，存到只有你能讀的檔案（`~/.bridgecli/playwright-token` 或 `browser.shared.tokenFile`）和 Claude 的工具設定檔。關掉後下次同步會移除程式管理的連線碼，舊設定備份可能仍有副本。已開啟的對話要重開才會套用。

代價：打開的期間，這台電腦上用你帳號跑的程式，都能不經詢問操作這個 Chrome，包括已經登入的網站；BridgeCLI 開的每個 AI 對話（包括排程、全自動的）和打得開你 BridgeCLI 網頁的人也一樣。只在自己的電腦打開，也可以另外開一個只登入想讓 AI 用的網站的 Chrome 使用者設定檔。

### 從主視窗交接

把一件事從主要的 Claude Code 視窗（Claude 桌面 App 或終端機裡）拿出來，交給別的 Claude 帳號、Codex 或 Gemini 在 BridgeCLI 裡做，做完結論回到主視窗。第一次用先照下面裝好。

1. 在主視窗打 `/handoff`：Claude 會寫一張交接單（要做什麼、你的原話、已經定的、相關檔案路徑），並告訴你存在哪裡。
2. 到 BridgeCLI：**＋ → 交接單** → 點那張單 → 選誰接 → 按**接交接單**。會開一個新對話，先讀單子。如果停在登入或「信任這個資料夾」，按**看畫面**回答。
3. 在那邊做事或討論。事情做完，或你說**「寫交接」**（「寫結論」、write handoff 也可以），它會把結論（請它控制在 1000 字內）寫進結論檔。
4. BridgeCLI 幾秒內看到結論檔，就把結論傳回主視窗（最多前 3000 字，加上全文檔案的路徑）。主視窗會被要求用一兩句跟你講重點，再接著原本的事。

看到結論回到主視窗之前，BridgeCLI 和原本的主視窗都不要關。

**安裝**（做一次）。在 BridgeCLI 資料夾最上層執行；可以把這一節整段貼給你的 AI，請它照著裝。目的地已經有同名檔案的話，先停下來確認。

```sh
# 1. 讓 bridgecli-handoff 在 PATH 裡（PATH 裡任何一個資料夾都可以）
mkdir -p ~/.local/bin
ln -s "$PWD/bin/bridgecli-handoff" ~/.local/bin/bridgecli-handoff

# 2. 把 /handoff 指令裝進 Claude Code
mkdir -p ~/.claude/commands
cp -i handoff/handoff.md ~/.claude/commands/handoff.md

# 3. BridgeCLI 如果是加這個功能之前就開著的，重開一次
```

- 選用：想用中文指令，把 `handoff.md` 另存一份叫 `交接.md`，就能打 `/交接`。
- 電腦要有 `python3`：用 `python3 --version` 確認。`~/.local/bin` 不在 `PATH` 裡的話，第 1 步跳過，改成把複製過去的 `handoff.md` 裡的 `bridgecli-handoff` 換成加了引號的完整路徑。
- 傳回去用的是跑 BridgeCLI 那台電腦上的 Claude 指令。BridgeCLI 找不到 `claude` 時，把 `BRIDGECLI_HANDOFF_CLAUDE` 設成它的完整路徑。
- 有自己設定資料夾（`CLAUDE_CONFIG_DIR`）、又沒有共用 `commands` 的帳號，要在 `<那個資料夾>/commands/` 也放一份 `handoff.md`。
- 已經開著的 Claude 視窗，重開那個視窗（或開新的）才會有 `/handoff`。`/handoff` 要在能跑本機指令的 Claude Code 對話裡用，一般聊天不行。

**怎麼運作、有什麼限制**

- 交接單是一般的文字檔，放在 `~/.bridgecli/handoff`：`<單子>.md`、`<單子>.md.json`（哪個視窗寫的、它的工作資料夾和對話編號）、`<單子>.md.result.md`（結論）、`<單子>.md.state`（有沒有傳到）。
- **資料會到哪裡**：交接單存在你的電腦，但接手的對話會讀它，所以內容會交給你選的那個帳號或 AI 服務；傳回結論時，部分結論也會經過 Claude。密碼、金鑰和不必要的個資不要寫進交接單，選你放心交給它的接手對象。
- **怎麼傳回去**：BridgeCLI 用主視窗那個設定資料夾跑一次很短的 `claude -p`（Haiku，允許 `ToolSearch`、`ListAgents`、`SendMessage`）把話帶到。每傳一次會用到那個帳號一點額度；先確認那個設定資料夾登入的是哪個帳號。
- 是照主視窗的對話編號和標題找它的：取一個清楚、不重複的標題比較好認，收到結論前不要改名。主視窗關掉後，開一個同名的新視窗也接不上。
- 結論檔存好，不等於傳到了。`<單子>.md.state` 會寫 `Delivered`（傳到了），或沒傳到的原因（主視窗關了或找不到、找不到 `claude`、沒登入），結論都留在檔案裡。排除原因後，把結論檔再存一次（不能是空的），BridgeCLI 會再傳一次。
- Codex、Gemini 讀單或寫結論時可能會問要不要允許。先看清楚路徑，只允許這張單需要的；寫不了檔的話，請它把結論顯示出來，你自己存。
- 主視窗和 BridgeCLI 要在同一台電腦、同一個使用者帳號下。
- 想換交接單資料夾：主視窗那邊設 `BRIDGECLI_HANDOFF_DIR`，BridgeCLI 設定檔把 `handoff.tickets` 設成 `{ "format": "markdown-sidecar", "directory": "<同一個完整路徑>" }`，兩邊都重開。
- 不要這個功能：`"handoff": { "tickets": null }`。設了 `handoff.tickets.launchArgv`（加上 `format` 和已經存在的 `directory`）就改用你自己的指令接單，BridgeCLI 不貼第一句、也不幫你傳結論。

### 規則健檢技能（選裝）

`skills/rule-checkup` 是一個 Claude Code 技能：量出每次開工會載入多少東西（CLAUDE.md、規則、外掛和技能說明、記憶），找出重複或互相打架的規則、太長的檔、最近沒用到的外掛和技能（預設 14 天），再列出可以省多少、前後對照。你對某一項說好之前只讀不改；每次修改都會先備份，可以還原。安裝：`python3 skills/rule-checkup/scripts/install.py`，開新的 Claude Code 對話打 `/rule-checkup`。說明：[skills/rule-checkup/README.md](../skills/rule-checkup/README.md)。

<a id="mac"></a>

## Mac App（v0.5.0 Beta）

點 Mac 選單列的 BridgeCLI 圖示，或在瀏海膠囊上按右鍵。選單跟著網頁的帳號順序，顯示 5 小時和每週的**剩餘**額度。「—」代表沒有讀數。App 約每分鐘向本機伺服器查詢一次，來源資料可能較早。在網頁用量列隱藏的帳號，仍會顯示在 Mac 選單。

選單約每 5 分鐘向三個公開網站查詢一次，也可以按「重新整理額度與狀態」。點服務名稱即可開啟公告。查詢只送出公開網址的請求，不附上帳號、額度或對話。

- [Claude Code](https://status.claude.com/) 和 [Codex API](https://status.openai.com/) 顯示官方元件狀態。
- [Vertex Gemini API](https://status.cloud.google.com/) 顯示 Google Cloud 是否有進行中的通報。這項資料不含 Antigravity CLI。

服務狀態與個別帳號能否登入分開判斷。官方資料讀取失敗會顯示「查詢不到」。

Mac App 有這幾樣：

- **一個原生視窗**，開的是同一個網頁；
- **背景小幫手**，讓伺服器一直開著；
- **macOS 系統通知**：對話做完、在等你、出錯時跳通知，點了直接打開那個對話；
- **動態島（瀏海膠囊）**：貼在瀏海兩側，顯示最急的一個對話；選單列圖示旁也有等你數。滑過去會展開，權限詢問讀得完整時，**能從瀏海直接按「允許／拒絕」**（讀不完整只給「打開對話」；送鍵前會再比對一次畫面）、打字回覆、停止在跑的對話，**會真的送鍵給 CLI**；不想要可以在設定頁「動態島」關掉；選單列右邊別的 App 圖示太多時，膠囊會自己收窄（只留記號、顏色點、件數），或只往左邊長，不會蓋住那些圖示；膠囊展開後有齒輪可以開設定，Dock 圖示按右鍵也有「設定…」，選單列圖示被瀏海擋住時也找得到；沒有瀏海的螢幕，要勾「外接螢幕也顯示」才會出現在上方中間；
- **設定頁「供應商」**：看 Claude（每個帳號）、Codex、Gemini 有沒有裝、有沒有登入；沒裝給安裝說明，沒登入按「登入」會打開終端機跑登入指令。Codex、Gemini 多加的帳號一個帳號一列，按那一列的「登入」或「加帳號…」會打開主視窗的帳號登入頁；
- **權限授權一次**（完整磁碟取用，見下面），它開的 CLI 也一起拿到。

**要先裝好網頁版**（上面的步驟），確認 `node server.mjs` 能跑；App 用的是同一個資料夾裡的 `server.mjs`。

**需要：** macOS 14 以上，和 Xcode Command Line Tools（終端機打 `xcode-select --install`；有完整 Xcode 也可以）。`node`、`tmux` 要在 `/opt/homebrew/bin`、`/usr/local/bin` 或 `~/.local/bin`，App 會把這幾個加進 `PATH`。

**建起來、裝好**

```sh
cd bridgecli/mac
./test.sh                 # 選用：離線測試
./build.sh                # 建出 mac/build/BridgeCLI.app
mkdir -p ~/Applications
ditto build/BridgeCLI.app ~/Applications/BridgeCLI.app
```

- 鑰匙圈裡有 Apple Development 憑證，`build.sh` 就用它簽；沒有就改用 ad-hoc 簽名，在自己的 Mac 上能用，但每次重建後都要重新把 App 加進「完整磁碟取用」。
- `build.sh` 會把 BridgeCLI 資料夾的位置記進 App。資料夾搬走了，就重建一次，或打 `defaults write io.github.sam85510.bridgecli serverDirectory /新的路徑`。
- App 開的是 `http://127.0.0.1:3100`。以前用過 `bin/bridgecli-service.mjs install` 的，先跑 `node bin/bridgecli-service.mjs uninstall`，讓 App 的小幫手來開伺服器。

**第一次打開**

1. 打開 `~/Applications/BridgeCLI.app`。如果 macOS 說無法打開（多半是從別台 Mac 複製過來的 App 才會這樣）：按住 Control 點 App → **打開** → **打開**；或到 **系統設定 → 隱私權與安全性**，按 **仍要打開**（舊版 macOS 叫「強制打開」）。
2. App 會登記背景小幫手。**系統設定 → 一般 → 登入項目** 裡 BridgeCLI 如果是關的，打開它。App 的設定頁要顯示背景小幫手「已啟用」。
3. **完整磁碟取用（一次就好）：** 在 App 的設定頁按「打開系統設定」，把 `BridgeCLI.app` 拖進 **完整磁碟取用** 清單、打開開關。之後 BridgeCLI 開的 CLI 也有同樣的權限，下載項目、文件這些資料夾就不會被擋。**這個權限很大：**App 和它開的每個 CLI 都能讀這台 Mac 受保護的資料（郵件、訊息、瀏覽器資料、備份）。只在自己信任的電腦上開；對話用不到受保護的資料夾就先不開。打開後照下面「重新接手」做一次，小幫手和伺服器才會拿到新的權限。

**更新 App 後：重新接手**

macOS 把權限算在「開伺服器的那個程式」頭上。小幫手重開後（裝了新版 App，或它被關掉），正在跑的伺服器和放 CLI 的 `tmux` 就不算 BridgeCLI 的了，App 視窗最上面會出現 **橘色提醒**。照下面做一次：

1. 等到沒有對話正在做事。第 3 步會把對話關掉再接回來。
2. 在終端機打：

   ```sh
   launchctl kickstart -k "gui/$(id -u)/io.github.sam85510.bridgecli.host"
   tmux -L bridgecli kill-server; tmux -L bridgeweb kill-server
   ```

   （`config.json` 有改 `tmux.socketName` 的，把 `bridgecli` 換成你設的名字。）
3. 等約 15 秒，小幫手會重新開伺服器。原本開著的對話會接回來（每隔幾秒接回一個，或在那個對話按「叫醒」）。
4. 橘色提醒消失，設定頁的「伺服器」和「CLI 主機」都寫 `BridgeCLI（這個 App）`。

伺服器是用別的方法開的（例如從終端機），第一次打開 App 也會看到橘色提醒，照同樣步驟做就好。

不要小幫手、也不要它再自動登記：`~/Applications/BridgeCLI.app/Contents/MacOS/BridgeCLI --unregister-host`（改回來用 `--register-host`）。

<a id="windows"></a>

## Windows：用 WSL2（v0.1.0 Beta，還沒實測）

沒有 Windows 原生版。可以在 WSL2（Ubuntu）裡照 Linux 的方式跑 BridgeCLI，再用 Windows 的瀏覽器打開網頁。**這些步驟還沒實際測過。**

1. 用系統管理員身分開 PowerShell，打 `wsl --install -d Ubuntu`，重開機後打開 **Ubuntu**。
2. 在 Ubuntu 裡：

   ```sh
   sudo apt update
   sudo apt install -y tmux git python3 lsof
   # 再裝 Node.js 20 以上，例如用 nvm：https://github.com/nvm-sh/nvm
   ```

3. 要用的 CLI **裝在 Ubuntu 裡**（照各家 CLI 的 Linux 安裝說明），在 Ubuntu 終端機登入一次。
4. clone 到 Linux 的家目錄（不要放 `/mnt/c` 底下，會很慢），再開伺服器：

   ```sh
   cd ~
   git clone https://github.com/sam85510/bridgecli.git bridgecli
   cd bridgecli
   node server.mjs
   ```

5. 用 Windows 的瀏覽器打開 `http://127.0.0.1:3100`。WSL2 預設會把 `localhost` 轉給 Windows。

- 手機連線：Windows 版 Tailscale 用 `tailscale serve --bg --https=443 http://localhost:3100` 應該一樣能用，還沒測。
- 開機自動啟動用的是 `systemd --user`，WSL 要先打開 systemd（在 `/etc/wsl.conf` 寫 `[boot] systemd=true`）。
- Windows 上沒有的：Mac App、`paraformer` 語音模型（要 macOS 的 `afconvert`）、偵測裝在 Windows 那邊的 Chrome 給 Claude in Chrome 用。

## macOS 權限

專案或工作資料夾放在 **下載項目**、**文件**、**桌面** 底下時，macOS 可能擋住讀取。到 **系統設定 → 隱私權與安全性 → 檔案與資料夾** 允許終端機（或用 LaunchAgent 啟動時允許 `node`）。

## 安全

- 伺服器只聽 `127.0.0.1`。手機只透過 Tailscale 這類私人網路連進來。
- 一定要設密碼（`auth.passwordFile` 或 `BRIDGE_PASSWORD` 環境變數），密碼檔權限設 `chmod 600`。登入 cookie 有 `Secure`，密碼登入要 HTTPS。
- 共編連結（預設關）會讓沒有密碼的人改你給出去的那幾頁，BridgeCLI 其他功能他們碰不到。不要把這些人的帳號加進 `auth.tailscaleAllowedLogins` 或 `auth.tailscaleLoginsFile`，加了就等於給他整個 BridgeCLI。[詳細](#共編連結)
- 不要公開到網路：打得開這個網頁的人，就能透過 CLI 在你的電腦上跑指令。

## 授權

[MIT](../LICENSE)：可以自由使用、修改、散布，保留著作權聲明即可。
