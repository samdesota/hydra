// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_AGENT_WORKER_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_AGENT_WORKER_H_

#include <string_view>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>
#include <fcntl.h>

#include "base/command_line.h"
#include "base/files/file_util.h"
#include "base/files/scoped_file.h"
#include "base/path_service.h"
#include "base/base_paths.h"
#include "base/process/launch.h"
#include "base/process/process.h"
#include "base/supports_user_data.h"
#include "base/threading/sequence_bound.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "chrome/browser/profiles/profile.h"

namespace hydra {
// One worker per browser profile, independent of tabs and shell reloads. All
// blocking I/O stays on a sequenced background runner. Browser death closes the
// private socket; Node treats EOF as shutdown and cancels its SDK children.
class AgentWorker {
 public:
  explicit AgentWorker(base::FilePath profile);
  ~AgentWorker();
  std::string Request(std::string request) {
    if (request.size() > 512 * 1024) return Error("Agent request is too large.");
    if (!socket_.is_valid() && !Start())
      return Error("Could not start the browser agent worker. Rebuild Hydra with its agent runtime.");
    request += '\n';
    size_t offset = 0;
    while (offset < request.size()) {
      if (!Wait(POLLOUT)) { Stop(); return Error("Agent worker disconnected. Retry to reconnect."); }
      const ssize_t count = write(socket_.get(), std::string_view(request).substr(offset).data(), request.size() - offset);
      if (count <= 0) { Stop(); return Error("Agent worker write failed."); }
      offset += count;
    }
    std::string response;
    while (response.size() < 16 * 1024 * 1024) {
      if (!Wait(POLLIN)) { Stop(); return Error("Agent worker timed out. Retry to reconnect."); }
      char buffer[8192];
      const ssize_t count = read(socket_.get(), buffer, sizeof(buffer));
      if (count <= 0) { Stop(); return Error("Agent worker exited. Retry to reconnect."); }
      response.append(buffer, count);
      if (response.back() == '\n') return response;
    }
    Stop(); return Error("Agent response is too large.");
  }
 private:
  static std::string Error(const char* message) {
    return std::string("{\"error\":\"") + message + "\"}";
  }
  bool Wait(short events) {
    pollfd descriptor{socket_.get(), events, 0};
    return poll(&descriptor, 1, 30000) > 0 && (descriptor.revents & events);
  }
  bool Start() {
    const auto* command = base::CommandLine::ForCurrentProcess();
    base::FilePath runtime = command->GetSwitchValuePath("hydra-agent-runtime");
    if (runtime.empty()) {
      const auto ui = command->GetSwitchValuePath("hydra-ui-dir");
      if (!ui.empty()) runtime = ui.DirName().AppendASCII("agents-worker");
      else {
        base::FilePath executable;
        if (!base::PathService::Get(base::DIR_EXE, &executable)) return false;
        runtime = executable.DirName().AppendASCII("Resources/hydra-agents");
      }
    }
    const auto node = runtime.AppendASCII("node");
    const auto script = runtime.AppendASCII("worker.mjs");
    if (!base::PathExists(node) || !base::PathExists(script)) return false;
    int pair[2];
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair) != 0) return false;
    base::ScopedFD parent(pair[0]), child(pair[1]);
    fcntl(parent.get(), F_SETFD, FD_CLOEXEC);
    fcntl(child.get(), F_SETFD, FD_CLOEXEC);
#if BUILDFLAG(IS_MAC)
    int no_sigpipe = 1;
    setsockopt(parent.get(), SOL_SOCKET, SO_NOSIGPIPE, &no_sigpipe, sizeof(no_sigpipe));
#endif
    base::CommandLine launch(node);
    launch.AppendArgPath(script);
    launch.AppendArgPath(profile_.AppendASCII("Agents"));
    base::LaunchOptions options;
    options.fds_to_remap.emplace_back(child.get(), STDIN_FILENO);
    options.fds_to_remap.emplace_back(child.get(), STDOUT_FILENO);
    process_ = base::LaunchProcess(launch, options);
    if (!process_.IsValid()) return false;
    socket_ = std::move(parent);
    return true;
  }
  void Stop() {
    socket_.reset();
    if (process_.IsValid()) {
      if (!process_.WaitForExitWithTimeout(base::Seconds(6), nullptr))
        process_.Terminate(0, true);
      process_.Close();
    }
  }
  base::FilePath profile_;
  base::ScopedFD socket_;
  base::Process process_;
};
class AgentWorkerOwner : public base::SupportsUserData::Data {
 public:
  explicit AgentWorkerOwner(Profile* profile);
  ~AgentWorkerOwner() override;
  base::SequenceBound<AgentWorker> worker;
};
inline AgentWorkerOwner* GetAgentWorker(Profile* profile) {
  static const int key = 0;
  auto* owner = static_cast<AgentWorkerOwner*>(profile->GetUserData(&key));
  if (!owner) {
    auto value = std::make_unique<AgentWorkerOwner>(profile);
    owner = value.get();
    profile->SetUserData(&key, std::move(value));
  }
  return owner;
}
}  // namespace hydra
#endif
