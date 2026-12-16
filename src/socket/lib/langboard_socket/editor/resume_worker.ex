defmodule LangboardSocket.Editor.ResumeWorker do
  @moduledoc false

  alias LangboardSocket.Editor.RunClient
  alias LangboardSocket.Graph.ResumeWorker

  def child_spec(options) do
    %{
      id: {__MODULE__, Keyword.fetch!(options, :approval_uid)},
      start: {__MODULE__, :start_link, [options]},
      restart: :temporary
    }
  end

  def start_link(options) when is_list(options) do
    context = %{
      approval_uid: Keyword.fetch!(options, :approval_uid),
      decision: Keyword.fetch!(options, :decision)
    }

    ResumeWorker.start_link(__MODULE__, Keyword.put_new(options, :run_client, RunClient), context)
  end

  def claim(state) do
    state.run_client.claim_resume(
      state.token,
      state.project_uid,
      state.context.approval_uid,
      state.context.decision
    )
  end

  def complete(%{claim: claim} = state, result) do
    state.run_client.complete_resume(
      claim.run_uid,
      claim.attempt,
      claim.thread_id,
      claim.session_id,
      result
    )
  end

  def renew(%{claim: claim} = state),
    do: state.run_client.renew_resume_lease(claim.run_uid, claim.attempt)

  def revoked(%{claim: claim} = state) do
    case state.run_client.finish(
           claim.run_uid,
           claim.attempt,
           "failed",
           "",
           "Editor AI scope access was revoked"
         ) do
      :ok -> event(state, :result_unknown, :forbidden)
      {:error, :conflict} -> event(state, :lease_lost, :conflict)
      {:error, reason} -> event(state, :result_unknown, reason)
    end
  end

  def event(state, event, data) do
    if is_pid(state.receiver) do
      send(state.receiver, {:editor_resume_event, state.context.approval_uid, event, data})
    end
  end
end
