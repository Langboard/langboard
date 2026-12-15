defmodule LangboardSocket.BoardChat.AcceptedRecovery do
  @moduledoc false
  alias LangboardSocket.AcceptedRecovery
  alias LangboardSocket.BoardChat.RunClient
  alias LangboardSocket.BoardChat.RunWorker

  def child_spec(options), do: %{id: __MODULE__, start: {__MODULE__, :start_link, [options]}}

  def start_link(options \\ []) do
    options
    |> Keyword.put_new(:run_client, RunClient)
    |> Keyword.put_new(:run_worker, RunWorker)
    |> Keyword.put_new(:supervisor, LangboardSocket.BoardChatRunSupervisor)
    |> AcceptedRecovery.start_link(&start_recovered/3)
  end

  defp start_recovered(runs, capacity, state) do
    Enum.reduce_while(runs, {capacity, state.active}, fn run, {remaining, active} ->
      options = [project_uid: run["project_uid"], recovery_run: run]

      case AcceptedRecovery.start_worker(state, run, active, options) do
        {:ok, updated} when remaining == 1 -> {:halt, {0, updated}}
        {:ok, updated} -> {:cont, {remaining - 1, updated}}
        {:error, :max_children} -> {:halt, {remaining, active}}
        _ -> {:cont, {remaining, active}}
      end
    end)
    |> elem(1)
  end
end
