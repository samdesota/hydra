// Copyright 2026 The Hydra Authors
#ifndef CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_AGENT_WORKER_H_
#define CHROME_BROWSER_UI_WEBUI_BROWSER_HYDRA_AGENT_WORKER_H_

#include <string_view>
#include "base/functional/bind.h"
#include "base/functional/callback.h"
#include "base/callback_list.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/threading/thread.h"
#include "base/task/bind_post_task.h"
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>
#include <fcntl.h>

#include "base/posix/eintr_wrapper.h"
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
#include "chrome/browser/ui/webui_browser/hydra/agent_devtools.h"
#include "chrome/browser/ui/webui_browser/hydra/buildflags.h"

namespace hydra {
// One worker per browser profile, independent of tabs and shell reloads. All
// blocking I/O stays on a sequenced background runner. Browser death closes the
// private socket; Node treats EOF as shutdown and cancels its SDK children.
class AgentWorker {
 public:
  // `devtools` receives the browser end of the worker's private DevTools socket.
  AgentWorker(base::FilePath profile, base::RepeatingCallback<void(std::string)> event,
              base::RepeatingCallback<void(base::ScopedFD)> devtools);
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
    base::FilePath runtime;
#if BUILDFLAG(HYDRA_DEV_UI)
    // These switches choose which `node` and `worker.mjs` run, so release
    // builds only ever start the signed runtime inside the app bundle.
    const auto* command = base::CommandLine::ForCurrentProcess();
    runtime = command->GetSwitchValuePath("hydra-agent-runtime");
    if (runtime.empty()) {
      const auto ui = command->GetSwitchValuePath("hydra-ui-dir");
      if (!ui.empty()) runtime = ui.DirName().AppendASCII("agents-worker");
    }
#endif
    if (runtime.empty()) {
      base::FilePath executable;
      if (!base::PathService::Get(base::DIR_EXE, &executable)) return false;
      runtime = executable.DirName().AppendASCII("Resources/hydra-agents");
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
    int event_pair[2];
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, event_pair) != 0) return false;
    base::ScopedFD event_parent(event_pair[0]), event_child(event_pair[1]);
    fcntl(event_parent.get(), F_SETFD, FD_CLOEXEC);
    fcntl(event_child.get(), F_SETFD, FD_CLOEXEC);
    int devtools_pair[2];
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, devtools_pair) != 0) return false;
    base::ScopedFD devtools_parent(devtools_pair[0]), devtools_child(devtools_pair[1]);
    fcntl(devtools_parent.get(), F_SETFD, FD_CLOEXEC);
    fcntl(devtools_child.get(), F_SETFD, FD_CLOEXEC);
#if BUILDFLAG(IS_MAC)
    setsockopt(devtools_parent.get(), SOL_SOCKET, SO_NOSIGPIPE, &no_sigpipe, sizeof(no_sigpipe));
#endif
    base::CommandLine launch(node);
    launch.AppendArgPath(script);
    launch.AppendArgPath(profile_.AppendASCII("Agents"));
    base::LaunchOptions options;
    options.fds_to_remap.emplace_back(child.get(), STDIN_FILENO);
    options.fds_to_remap.emplace_back(child.get(), STDOUT_FILENO);
    options.fds_to_remap.emplace_back(event_child.get(), 3);
    options.environment["HYDRA_APP_EVENTS_FD"] = "3";
    options.fds_to_remap.emplace_back(devtools_child.get(), 4);
    options.environment["HYDRA_CDP_FD"] = "4";
    process_ = base::LaunchProcess(launch, options);
    if (!process_.IsValid()) return false;
    socket_ = std::move(parent);
    events_ = std::move(event_parent);
    devtools_.Run(std::move(devtools_parent));
    if (!event_thread_.Start()) { Stop(); return false; }
    event_thread_.task_runner()->PostTask(FROM_HERE, base::BindOnce(
        &AgentWorker::ReadEvents, base::Unretained(this)));
    return true;
  }
  void ReadEvents() {
    std::string pending;
    char buffer[4096];
    while (true) {
      const ssize_t count = HANDLE_EINTR(read(events_.get(), buffer, sizeof(buffer)));
      if (count <= 0) break;
      pending.append(buffer, count);
      size_t newline;
      while ((newline = pending.find('\n')) != std::string::npos) {
        event_.Run(pending.substr(0, newline));
        pending.erase(0, newline + 1);
      }
      if (pending.size() > 64 * 1024) break;
    }
    event_.Run("{\"error\":\"App worker disconnected. Reopen the app.\"}");
  }
  void Stop() {
    if (events_.is_valid()) shutdown(events_.get(), SHUT_RDWR);
    event_thread_.Stop();
    events_.reset();
    socket_.reset();
    if (process_.IsValid()) {
      if (!process_.WaitForExitWithTimeout(base::Seconds(6), nullptr))
        process_.Terminate(0, true);
      process_.Close();
    }
  }
  base::FilePath profile_;
  base::RepeatingCallback<void(std::string)> event_;
  base::RepeatingCallback<void(base::ScopedFD)> devtools_;
  base::ScopedFD events_;
  base::Thread event_thread_{"HydraAppEvents"};
  base::ScopedFD socket_;
  base::Process process_;
};
class AgentWorkerOwner : public base::SupportsUserData::Data {
 public:
  explicit AgentWorkerOwner(Profile* profile);
  ~AgentWorkerOwner() override;
  base::RepeatingCallbackList<void(const std::string&)> events;
  base::SequenceBound<AgentWorker> worker;
 private:
  raw_ptr<Profile> profile_;
  // Replaced whenever the worker (re)starts; lives on the UI thread.
  std::unique_ptr<AgentDevTools> devtools_;
  base::WeakPtrFactory<AgentWorkerOwner> weak_factory_{this};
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
