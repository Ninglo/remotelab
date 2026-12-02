# Personal Google accounts in Antigravity

In Index, open **Settings → 我的 Antigravity → 连接个人 Gemini**. Download the connection program and run its login command on your own computer with Node.js 22 or later and Antigravity CLI installed. Sign in with your Google account in Antigravity, then exit the CLI. Generate an Index connection code, run the connection command shown in Settings, and enter the code in the same terminal. The code can be used once and expires after five minutes.

To operate files across folders from your private Index web chat, enter **本机读写** at the file-access prompt on your own computer. Choose **Antigravity · 个人 Google** in the web chat, give an absolute path and describe the edit. For example, ask it to create a new text file in Downloads, change one line, and read it back. This connection uses the local CLI's native file tools and the signed-in OS user's access. Content used in a request can go to Google and appear in the private Index transcript. File mode runs from an isolated working directory, with shell, browser and MCP tools blocked, and reserves the connection program, CLI binary and dedicated account profile. This mode does not need an Index MCP configuration. Stop the connection with Ctrl+C or disconnect in Settings. A new connection requires a fresh local choice.

When you want to share one read-only folder, paste its local directory path, or press Enter to skip. Pick a folder you can share with Google. In your own private Index chat, select **Antigravity · 个人 Google** and ask it to list the folder or quote a named text file. The device reads names and UTF-8 text on demand, including subdirectories. Large results are paged. A new pairing lets you change or clear the selection. The working directory is the selected folder for ordinary document folders. Projects with startup customizations or inherited repository settings use an isolated working directory with the same read-only access to the selected folder. Requests without private context access use the isolated directory.

In a private Index web chat with **Antigravity · 个人 Google**, send `列出本机目录` or `读取本机文件 子目录/说明.txt` to read from that folder directly. Pasted absolute paths inside the selected folder also work. Expand the tool record for the listing or source text. For analysis, type the file command on the first line and a question on the next line of the same message. The device sends the selected UTF-8 text page to Gemini directly. Use the displayed offset for additional pages. Blank selections, missing files and unsupported text encoding produce a diagnosis in the answer. Folder selection is independent of the optional historical transcript.

If Gemini reports that the tools are missing, run the latest downloaded worker and read its terminal after one request. It distinguishes a request without private context authorization, a CLI that did not request the tool list, and the tool names actually listed for that request. With a selected folder, ask for the contents of a known file by relative path. On Windows, use the worker's login command if the isolated profile requests sign-in.

During pairing, press Enter to confirm each request in the terminal, or type **y** to enable daily mode for that connection. In daily mode, text messages you send in your private Index web sessions run directly when you choose **Antigravity · 个人 Google**. The terminal must remain connected. Requests outside that scope still need individual confirmation. Each prompt runs through the signed-in Antigravity CLI. In read-only mode the local CLI can use the Index lookup tool during a private request. Shell, write and browser tools are blocked. Direct filesystem tools are blocked; the optional device reader serves only entries inside the selected folder and skips linked files. Connections renew while the terminal is present. Disconnect in Settings or press Ctrl+C in the terminal to revoke access.

The current worker can share one historical Antigravity transcript at pairing. Enter its conversation ID (or a unique prefix of at least eight characters) or the absolute path to an exported UTF-8 TXT/JSONL log. For an ID, the worker looks for the documented transcript in the CLI, App and IDE data directories. If the version did not save a transcript there, select an existing export. Leave the selection empty to skip history sharing. The device pins the selected file and exposes it only to human-initiated private Index web requests. Ask Gemini about the selected run, or send exactly `读取已选会话` to inspect the first page without invoking Gemini. For more, send the next command shown in the answer. Reconnect to select a different transcript.

For new private web turns, the updated worker reads native stream-json events. After the CLI returns, expand the process block in the Index conversation to inspect reported tool names, arguments, output or errors, step duration and thinking token counts when provided. Long fields and excess events are marked as truncated. A cancelled or disconnected device may return no trace. Older workers return their usual final answer. Download the new worker in Settings and reconnect to enable details.

Google credentials remain in the local Antigravity profile. Index retains the messages and responses in its usual Session history. Index routes a new request to the accepting person's connection and never falls back to a shared Antigravity login. A paired device cannot receive another person's requests. Follow-ups use that Session's local conversation while the connection is open. After a reconnect or Index restart, pair the device again. A stopped, disconnected or interrupted request is not automatically sent again.

The model picker uses the list reported by `agy models` from the paired device's Index Google profile. Models such as Gemini 4 Neon appear when that profile can use them. The **Default** option uses the local CLI's default. If only **Default** is available, download the latest connection program, reconnect, and refresh the page. An older connection program can still run the local default model. When a local call fails, Index displays the reported failure in the conversation.

Automatic memory review skips personal Antigravity turns. The access granted to a paired device applies to interactive requests from the account owner.

## Reference Index context

With **Antigravity · 个人 Google** selected, type your question and send it normally. Gemini decides when it needs past information and can call a read-only tool to search the relevant Index source. By confirming a request or enabling daily mode for the connection, you permit eligible requests to send matching excerpts and source links to Google within your existing Index access. Index returns up to four excerpts per call and expires lookup access when the request ends. The tool is available in eligible private Sessions. If you already connected a device using an older program, download the updated program and reconnect to enable this tool. Your existing local Google login can be reused.

- Dialogue search covers visible messages in the Index Sessions you own, including previous Codex and Gemini answers. Hidden blocks, background operations, assistant progress and tool output are excluded.
- Dialogue search also lists your own SG Codex session titles from the shared session catalog (title, time, account and `codex resume <id>`; no transcript). Only your own entries are returned; open the original in SG Codex.
- Project memory uses the registered project ledger. It covers projects explicitly bound to your Sessions or confirmed in your verified participation records. A result links to the registered project brief or the associated Session.
- Work summaries show the goal, conclusions and next steps recorded for your Sessions and the latest outcome of your own registered work.

This feature covers sources that Index can read. Provider conversations that exist outside Index and the company directory are outside this search.

## Instance enablement

> Enable personal Antigravity on the requested instance. Set `REMOTELAB_PERSONAL_ANTIGRAVITY=1` on its chat service. Verify the real browser/API flow with two test People and two devices, then have real account owners sign in on their own computers and verify which Google accounts the runs used. Do not share or copy credentials between devices or into Index.

The feature is off by default. Removed or expired device connections end pending requests and require a fresh pairing. Remove the instance flag and restart its chat service to disable the entry point.

Automated verification uses two Index accounts and checks the MCP tool over stdio against the real lookup route. Google account behavior requires a signed-in device check.

```sh
node scripts/run-with-clean-instance-env.mjs node tests/test-personal-antigravity.mjs
```
