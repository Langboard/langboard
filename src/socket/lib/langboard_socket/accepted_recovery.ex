defmodule LangboardSocket.AcceptedRecovery do
  @moduledoc false
  use GenServer

  def start_link(options, start_recovered) do
    GenServer.start_link(__MODULE__, {options, start_recovered})
  end

  @impl true
  def init({options, start_recovered}) do
    state = %{
      start_recovered: start_recovered,
      run_client: Keyword.fetch!(options, :run_client),
      run_worker: Keyword.fetch!(options, :run_worker),
      supervisor: Keyword.fetch!(options, :supervisor),
      interval_ms:
        Keyword.get(
          options,
          :interval_ms,
          Application.fetch_env!(:langboard_socket, :board_chat_recovery_interval_ms)
        ),
      max_workers: Application.fetch_env!(:langboard_socket, :socket_max_in_flight_commands),
      active: %{},
      cursor: nil
    }

    send(self(), :scan)
    {:ok, state}
  end

  @impl true
  def handle_info(:scan, state) do
    capacity =
      max(state.max_workers - DynamicSupervisor.count_children(state.supervisor).active, 0)

    next_state =
      if capacity == 0 do
        state
      else
        case state.run_client.list_accepted(min(capacity, 100), after_run_uid: state.cursor) do
          {:ok, []} ->
            %{state | cursor: nil}

          {:ok, runs} ->
            %{
              state
              | active: state.start_recovered.(runs, capacity, state),
                cursor: List.last(runs)["run_uid"]
            }

          {:error, _reason} ->
            state
        end
      end

    Process.send_after(self(), :scan, state.interval_ms)
    {:noreply, next_state}
  end

  def handle_info({:DOWN, reference, :process, _pid, _reason}, state) do
    active = Map.reject(state.active, fn {_run_uid, current} -> current == reference end)
    {:noreply, %{state | active: active}}
  end

  def handle_info(_message, state), do: {:noreply, state}

  def start_worker(state, run, active, options) do
    run_uid = run["run_uid"]

    if Map.has_key?(active, run_uid) do
      :active
    else
      case DynamicSupervisor.start_child(state.supervisor, {state.run_worker, options}) do
        {:ok, pid} -> {:ok, Map.put(active, run_uid, Process.monitor(pid))}
        {:error, _reason} = error -> error
      end
    end
  end
end
