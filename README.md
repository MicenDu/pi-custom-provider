# Pi Custom Provider

A standalone Pi extension for interactively adding and managing OpenAI- and Anthropic-compatible API providers. It uses Pi's public Extension API and standard configuration files; no Pi source changes or protocol proxy are required.

## Requirements

- Pi 0.84.1 or newer
- Node.js 20 or newer
- A provider implementing one of these native Pi protocols:
  - OpenAI Chat Completions (`openai-completions`)
  - OpenAI Responses (`openai-responses`)
  - Anthropic Messages (`anthropic-messages`)
- A standard authenticated `GET <base-url>/models` endpoint

## Install

The commands are the same in PowerShell, Windows Terminal, Bash, and other shells.

### From GitHub

```sh
pi install https://github.com/MicenDu/pi-custom-provider
```

### From npm

After the package is published under your scope:

```sh
pi install npm:@<scope>/pi-custom-provider
```

### Local development

From the parent directory of this checkout:

```sh
pi install ./pi-custom-provider
```

For a one-off test without changing Pi settings:

```sh
pi -e ./pi-custom-provider
```

Restart Pi after the first installation so the extension is loaded.

## Commands

```text
/custom-provider add
/custom-provider list
/custom-provider refresh [provider]
/custom-provider edit [provider]
/custom-provider remove [provider]
```

`provider` can be the generated provider ID, such as `custom-example-ai-chat`, or an unambiguous logical provider name. If it is omitted, the extension opens a selector.

### Add

Run:

```text
/custom-provider add
```

The wizard asks for:

1. Provider name
2. Native protocol
3. Base URL
4. API Key, entered in a masked field
5. Whether to save all discovered models or select individual models

The extension fetches models with a 15-second timeout. Anthropic model pagination is followed using `after_id`; duplicate model IDs are removed. Plain HTTP endpoints require explicit confirmation.

After a successful save, run `/model` and select one of the new models. The extension registers the provider through Pi's public `registerProvider()` API, so current Pi versions make it available immediately. If live registration fails, the configuration remains saved and the extension explicitly asks you to run `/reload`.

### Refresh

Refresh discovers newly available models and keeps every locally configured model. It never removes a local model merely because the remote endpoint omitted it.

```text
/custom-provider refresh custom-example-ai-chat
```

### Edit

Edit changes the endpoint and/or API key for an existing protocol binding, rediscovers models, and lets you save all or select models. A logical provider can have separate Chat Completions, Responses, and Anthropic bindings.

### Remove

Remove shows the endpoint and model count before deleting that binding and its corresponding credential. Other providers and credentials are retained.

## Configuration and security

The extension writes only Pi's standard files:

- `~/.pi/agent/models.json`: provider metadata and model catalog
- `~/.pi/agent/auth.json`: API keys

On Windows, `~` is the current user's home directory, for example `C:\Users\Alice`. On Linux it is typically `/home/alice`.

`models.json` contains no API keys and can be exported or synchronized between trusted devices. `auth.json` contains secrets and must not be committed to Git, copied into backups intended for sharing, or synchronized across devices.

On a new device:

1. Install Pi and this extension.
2. Copy `models.json` only if you want to reuse the catalog metadata.
3. Run `/custom-provider add` or `/custom-provider edit` locally and enter the API key on that device.

The extension writes JSON through a temporary file, flushes it, and atomically renames it. Existing top-level configuration, unrelated providers, credentials, and unknown provider fields are retained. If credential persistence fails after model persistence, the model file is rolled back. `auth.json` is written with owner-only permissions where the operating system supports POSIX modes.

Extensions run with the user's full permissions. Install this package only from a source you trust.

## Development

```sh
npm install
npm run check
npm test
```

No shell command is used by the extension at runtime. File and network operations use Node.js APIs and work on Windows and Linux.

## Known limitations

- Only Pi's three listed native protocols are supported. The extension does not proxy, translate protocols, parse custom streams, guess capabilities, implement OAuth, or provide failover/load balancing.
- Model capabilities and costs are initialized conservatively because standard `/models` responses usually do not provide Pi's full model metadata. Adjust those fields in `models.json` when required.
- Secret masking is available in interactive TUI mode. Non-interactive print/JSON mode cannot run the setup wizard.
- Immediate `/model` availability depends on Pi's public dynamic provider registration API. Pi 0.84.1 supports it; if a future or older runtime rejects live registration, run `/reload` after saving.
- Atomic rename prevents partial JSON files but does not coordinate simultaneous writes from multiple Pi processes. Avoid changing providers concurrently in two Pi instances.
