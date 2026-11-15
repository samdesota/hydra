// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_AGENT_DEVTOOLS_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_AGENT_DEVTOOLS_H_

#include <optional>
#include <string>

#include "base/containers/span.h"
#include "base/files/scoped_file.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "base/task/sequenced_task_runner.h"
#include "content/public/browser/devtools_agent_host.h"
#include "content/public/browser/devtools_agent_host_client.h"

namespace hydra {
class AgentDevToolsChannel;
// Browser-wide Chrome DevTools Protocol for the agent worker over its private
// socket, framed like --remote-debugging-pipe (NUL-terminated JSON). No port
// is opened. The worker scopes what each agent sees (packages/agents/server/
// browser-relay.mjs). Hydra.listTabs maps Hydra tab UUIDs to page targets.
// Defined in workspace_handler.cc; lives on the UI thread.
class AgentDevTools final : public content::DevToolsAgentHostClient {
 public:
  explicit AgentDevTools(base::ScopedFD socket);
  ~AgentDevTools() override;
  AgentDevTools(const AgentDevTools&) = delete;
  AgentDevTools& operator=(const AgentDevTools&) = delete;
  void DispatchProtocolMessage(content::DevToolsAgentHost*,
                               base::span<const uint8_t> message) override;
  void AgentHostClosed(content::DevToolsAgentHost*) override;

 private:
  void Send(std::string message);
  void Receive(std::optional<std::string> message);
  scoped_refptr<AgentDevToolsChannel> channel_;
  scoped_refptr<base::SequencedTaskRunner> writer_;
  scoped_refptr<content::DevToolsAgentHost> host_;
  base::WeakPtrFactory<AgentDevTools> weak_factory_{this};
};
}  // namespace hydra
#endif
