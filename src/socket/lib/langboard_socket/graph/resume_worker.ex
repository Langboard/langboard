defmodule LangboardSocket.Graph.ResumeWorker do
  @moduledoc false
  use GenServer

  alias LangboardSocket.Graph.ResumeClient

  def start_link(adapter, options, context) do
    GenServer.start_link(__MODULE__, {adapter, options, context})
  end

  @impl true
  def init({adapter, options, context}) do
    graph_timeout = Application.fetch_env!(:langboard_socket, :graph_timeout_ms)

    state = %{
      adapter: adapter,
      context: context,
      token: Keyword.fetch!(options, :token),
      project_uid: Keyword.fetch!(options, :project_uid),
      receiver: Keyword.fetch!(options, :receiver),
      run_client: Keyword.fetch!(options, :run_client),
      graph_client: Keyword.get(options, :graph_client, ResumeClient),
      graph_supervisor:
        Keyword.get(options, :graph_supervisor, LangboardSocket.BoardChatGraphTaskSupervisor),
      lease_interval: max(div(graph_timeout, 4), 1_000),
      claim: nil,
      graph_task: nil
    }

    {:ok, state, {:continue, :claim}}
  end

  @impl true
  def handle_continue(:claim, state) do
    case state.adapter.claim(state) do
      {:ok, claim} ->
        start_graph_resume(%{state | claim: claim})

      {:error, reason} ->
        state.adapter.event(state, :claim_failed, reason)
        {:stop, :normal, state}
    end
  end

  defp start_graph_resume(%{claim: claim} = state) do
    owner = self()

    case Task.Supervisor.start_child(state.graph_supervisor, fn ->
           result = state.graph_client.resume(claim.thread_id, claim.session_id, claim.resume)
           send(owner, {:graph_result, self(), result})
         end) do
      {:ok, pid} ->
        monitor = Process.monitor(pid)
        Process.send_after(self(), :renew_lease, state.lease_interval)
        {:noreply, %{state | graph_task: %{pid: pid, monitor: monitor}}}

      {:error, _reason} ->
        state.adapter.event(state, :result_unknown, :capacity)
        {:stop, :normal, state}
    end
  end

  @impl true
  def handle_info(
        {:graph_result, pid, {status, _} = result},
        %{graph_task: %{pid: pid, monitor: monitor}} = state
      )
      when status in [:ok, :error] do
    Process.demonitor(monitor, [:flush])

    with {:ok, graph_result} <- result,
         {:ok, persisted} <- state.adapter.complete(state, graph_result) do
      state.adapter.event(state, :completed, persisted)
    else
      {:error, reason} -> state.adapter.event(state, :result_unknown, reason)
    end

    {:stop, :normal, state}
  end

  def handle_info(
        {:DOWN, reference, :process, _pid, _reason},
        %{graph_task: %{monitor: reference}} = state
      ) do
    state.adapter.event(state, :result_unknown, :graph_crash)
    {:stop, :normal, state}
  end

  def handle_info(:renew_lease, state) do
    case state.adapter.renew(state) do
      :ok ->
        Process.send_after(self(), :renew_lease, state.lease_interval)
        {:noreply, state}

      {:error, :conflict} ->
        state.adapter.event(state, :lease_lost, :conflict)
        {:stop, :normal, state}

      {:error, :forbidden} ->
        state.adapter.revoked(state)
        {:stop, :normal, state}

      {:error, reason} when reason in [:unauthorized, :expired_token] ->
        state.adapter.event(state, :result_unknown, reason)
        {:stop, :normal, state}

      {:error, _reason} ->
        Process.send_after(self(), :renew_lease, max(div(state.lease_interval, 6), 1_000))
        {:noreply, state}
    end
  end

  def handle_info(_message, state), do: {:noreply, state}

  @impl true
  def terminate(_reason, %{graph_task: %{pid: pid}, graph_supervisor: supervisor}) do
    Task.Supervisor.terminate_child(supervisor, pid)
    :ok
  end

  def terminate(_reason, _state), do: :ok
end
