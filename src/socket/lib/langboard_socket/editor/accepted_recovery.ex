defmodule LangboardSocket.Editor.AcceptedRecovery do
  @moduledoc false
  alias LangboardSocket.AcceptedRecovery
  alias LangboardSocket.Editor.RunClient
  alias LangboardSocket.Editor.RunWorker

  def child_spec(options), do: %{id: __MODULE__, start: {__MODULE__, :start_link, [options]}}

  def start_link(options \\ []) do
    options
    |> Keyword.put_new(:run_client, RunClient)
    |> Keyword.put_new(:run_worker, RunWorker)
    |> Keyword.put_new(:supervisor, LangboardSocket.EditorRunSupervisor)
    |> AcceptedRecovery.start_link(&start_recovered/3)
  end

  defp start_recovered(runs, _capacity, state) do
    Enum.reduce(runs, state.active, fn run, active ->
      options = [
        token: nil,
        receiver: nil,
        command: %{
          "task_id" => run["task_id"],
          "project_uid" => run["project_uid"],
          "kind" => run["kind"]
        },
        recovery_run: run
      ]

      case AcceptedRecovery.start_worker(state, run, active, options) do
        {:ok, updated} -> updated
        _ -> active
      end
    end)
  end
end
