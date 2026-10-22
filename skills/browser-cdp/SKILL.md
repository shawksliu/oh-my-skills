---
name: browser-cdp
description: Connect to local Chrome via CDP (DevToolsActivePort) and execute web automation tasks using /browser.
disable-model-invocation: true
---

# Browser CDP

Connects to a running local Chrome instance via Chrome DevTools Protocol (CDP) and delegates browser tasks to `/browser`.

## Steps

### 1. Pre-flight CDP Probe & Sync

Parse the CDP port from user input (default: `9222`). Run the pre-flight script:

```powershell
# 仓库相对路径执行：
powershell -ExecutionPolicy Bypass -File "skills/browser-cdp/scripts/ensure-cdp.ps1" -Port <PORT>

# 或全局配置路径执行：
powershell -ExecutionPolicy Bypass -File "~/.gemini/config/skills/browser-cdp/scripts/ensure-cdp.ps1" -Port <PORT>
```

Parse the JSON output.

- **Completion criterion**: Script exits with code 0 and outputs valid JSON.

---

### 2. Handle Connection State

- **If `status == "not_running"`**:
  Do not guess or auto-launch background processes. Provide the user with the exact PowerShell command to start Chrome with debugging enabled:
  ```powershell
  & "C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=<PORT>
  ```
  *(If keeping existing Chrome windows open, recommend appending `--user-data-dir="<CUSTOM_PATH>"`).*
  Stop and wait for the user to confirm Chrome is running.

- **If `status == "ready"`**:
  Proceed directly to Step 3.

---

### 3. Delegate to Browser Subagent

Call `invoke_subagent` with:
- **`TypeName`**: `browser`
- **`Role`**: `CDP Browser Operator`
- **`Prompt`**: Formulated with the following directives:
  1. **Connection**: Connect to local Chrome via the synced DevTools port.
  2. **Session Reuse**: Operate within the user's existing Chrome window. Reuse or open a new tab for the task.
  3. **Preserve Session**: Keep the Chrome window open upon task completion so user session state and tabs remain intact.
  4. **Task**: State the user's explicit web goal and instructions.

- **Completion criterion**: Subagent is invoked and returns the outcome of the browser task.
