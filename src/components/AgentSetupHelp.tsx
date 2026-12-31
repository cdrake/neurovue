import { Bot, Check, Copy, X } from 'lucide-react'
import { type JSX, useEffect, useRef, useState } from 'react'
import type { AgentServerStatus } from '../hooks/useAgentClient'

type Client = { title: string; note: string; snippet: string; after?: string }

/** Setup for each agent client, for the server at `url`. Mirrors the README. */
export function agentClients(url: string): Client[] {
  return [
    {
      title: 'Claude Code',
      note: 'In a terminal:',
      snippet: `claude mcp add --transport http neurovue ${url}`,
      after:
        'To allow every NeuroVue tool without asking each time, run /permissions in Claude Code and add mcp__neurovue to Allow, or add it to permissions.allow in ~/.claude/settings.json.',
    },
    {
      title: 'Codex',
      note: 'In a terminal. The CLI, IDE extension and Codex app share it:',
      snippet: `codex mcp add neurovue --url ${url}`,
      after:
        'To allow every NeuroVue tool without asking each time, add default_tools_approval_mode = "approve" under [mcp_servers.neurovue] in ~/.codex/config.toml.',
    },
    {
      title: 'Claude desktop',
      note: 'Add to claude_desktop_config.json (Mac: ~/Library/Application Support/Claude/; Windows: %APPDATA%\\Claude\\), then quit and reopen Claude:',
      snippet: JSON.stringify(
        {
          mcpServers: {
            neurovue: {
              command: 'npx',
              args: ['-y', 'mcp-remote', url],
            },
          },
        },
        null,
        2,
      ),
      after:
        'Claude asks before it first uses each NeuroVue tool: choose Always allow.',
    },
  ]
}

function serverState(status: AgentServerStatus | null): string {
  if (!status?.enabled) return 'Off. Turn on View → Allow AI Agents first.'
  if (status.error) return `On, but not running: ${status.error}`
  if (status.port !== status.preferredPort)
    return `On. Port ${status.preferredPort} was in use, so it moved to ${status.port}: update agents set up for ${status.preferredPort}.`
  return 'On. Start NeuroVue before the agent, or restart the agent.'
}

function CopyButton({ text }: { text: string }): JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <button
      aria-label="Copy"
      className="nv-icon-button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }}
      title="Copy"
      type="button"
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}

/** Help → Connect AI Agents: how to point each client at this app's MCP server. */
export function AgentSetupHelp({
  open,
  onClose,
  pickedFoldersOnly,
  status,
}: {
  open: boolean
  onClose: () => void
  /** The App Store edition: agents open nothing until a folder is added. */
  pickedFoldersOnly: boolean
  status: AgentServerStatus | null
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])
  // Before the first status arrives, the release default.
  const url = `http://127.0.0.1:${status?.port ?? 4242}/mcp`
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape already closes it.
    <dialog
      aria-labelledby="nv-agent-setup-title"
      className="nv-controls-help nv-agent-setup"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      onClose={onClose}
      ref={ref}
    >
      <header>
        <h2 id="nv-agent-setup-title">
          <Bot size={16} aria-hidden="true" /> Connect AI agents
        </h2>
        <button
          aria-label="Close"
          className="nv-icon-button"
          onClick={onClose}
          type="button"
        >
          <X size={16} />
        </button>
      </header>
      <p className="nv-controls-hint">
        NeuroVue serves MCP at <code>{url}</code>. {serverState(status)}
      </p>
      <p className="nv-controls-hint">
        {pickedFoldersOnly
          ? 'Agents can open files only in the folders you add in View → Agent Folders….'
          : 'Agents can open files in your home folder, or only in the folders you choose in View → Agent Folders….'}
      </p>
      {agentClients(url).map((client) => (
        <section key={client.title}>
          <h3>{client.title}</h3>
          <p className="nv-controls-hint">{client.note}</p>
          <div className="nv-agent-snippet">
            <pre>{client.snippet}</pre>
            <CopyButton text={client.snippet} />
          </div>
          {client.after && <p className="nv-controls-hint">{client.after}</p>}
        </section>
      ))}
    </dialog>
  )
}
