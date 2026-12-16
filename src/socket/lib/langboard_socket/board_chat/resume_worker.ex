defmodule LangboardSocket.BoardChat.ResumeWorker do
  @moduledoc false

  alias LangboardSocket.BoardChat.RunClient
  alias LangboardSocket.Graph.ResumeWorker

  def child_spec(options) do
    %{
      id: {__MODULE__, Keyword.fetch!(options, :command)["message_uid"]},
      start: {__MODULE__, :start_link, [options]},
      restart: :temporary
    }
  end

  def start_link(options) when is_list(options) do
    ResumeWorker.start_link(
      __MODULE__,
      Keyword.put_new(options, :run_client, RunClient),
      Keyword.fetch!(options, :command)
    )
  end

  def claim(state),
    do: state.run_client.claim_resume(state.token, state.project_uid, state.context)

  def complete(%{claim: claim} = state, result) do
    state.run_client.complete_resume(
      state.project_uid,
      claim.run_uid,
      claim.attempt,
      claim.thread_id,
      claim.session_id,
      result
    )
  end

  def renew(%{claim: claim} = state) do
    state.run_client.renew_resume_lease(state.project_uid, claim.run_uid, claim.attempt)
  end

  def revoked(state), do: event(state, :result_unknown, :forbidden)

  def event(state, :completed, persisted) do
    original = persisted.original_message
    receiver_event(state, :buffer, %{uid: original["uid"], message: original["message"]})
    receiver_event(state, :end, %{uid: original["uid"], status: :success})

    if resumed = persisted.resumed_message do
      receiver_event(state, :start, %{ai_message: resumed})
      receiver_event(state, :buffer, %{uid: resumed["uid"], message: resumed["message"]})
      receiver_event(state, :end, %{uid: resumed["uid"], status: :success})
    end

    receiver_event(state, :finished, %{})
  end

  def event(state, :lease_lost, _reason), do: receiver_event(state, :lease_lost, %{})
  def event(state, event, reason), do: receiver_event(state, event, %{reason: reason})

  defp receiver_event(state, event, data) do
    send(
      state.receiver,
      {:board_chat_resume_event, state.project_uid, state.context["message_uid"], event, data}
    )
  end
end
