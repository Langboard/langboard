"""Bounded model/tools graph; approval and API policy remain owned by the caller."""

import asyncio
import time
from copy import deepcopy
from operator import add
from typing import Annotated, Any, Awaitable, Callable, TypedDict
from langchain_core.messages import AIMessage, BaseMessage, ToolMessage
from langchain_core.tools import StructuredTool
from langgraph.errors import GraphBubbleUp, GraphRecursionError
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages
from langgraph.prebuilt import ToolNode


def _extract_total_tokens(message: BaseMessage) -> int:
    usage = getattr(message, "usage_metadata", None)
    if not isinstance(usage, dict):
        return 0
    total = usage.get("total_tokens")
    if isinstance(total, (int, float)) and total > 0:
        return int(total)
    input_tokens = usage.get("input_tokens")
    output_tokens = usage.get("output_tokens")
    summed = (int(input_tokens) if isinstance(input_tokens, (int, float)) else 0) + (
        int(output_tokens) if isinstance(output_tokens, (int, float)) else 0
    )
    return max(summed, 0)


class AgentLoopState(TypedDict):
    messages: Annotated[list[BaseMessage], add_messages]
    tool_results: Annotated[list[dict[str, Any]], add]
    rounds: int
    total_tokens: int
    final: bool
    pending_calls: list[dict[str, Any]]
    call_index: int
    pending_approval: dict[str, Any] | None


async def invoke_agent_loop(
    chat_model: Any,
    tool_model: Any,
    messages: list[BaseMessage],
    tools: list[Any],
    invoke_model: Callable[..., Awaitable[BaseMessage]],
    approval: Callable[..., Awaitable[str | None]],
    timeout: float,
    *,
    prepare: Callable[[str, dict[str, Any]], Awaitable[dict[str, Any] | None]] | None = None,
    recursion_limit: int = 64,
    max_total_duration: float | None = None,
    max_total_tokens: int | None = None,
) -> tuple[BaseMessage, list[dict[str, Any]]]:
    tool_map = {tool.name: tool for tool in tools}
    started_at = time.monotonic()
    collected_tool_results: list[dict[str, Any]] = []

    def _duration_exceeded() -> bool:
        return max_total_duration is not None and (time.monotonic() - started_at) >= max_total_duration

    def receipt_tool(tool):
        async def invoke(**args):
            try:
                result = await tool.ainvoke(args)
            except GraphBubbleUp:
                # Preserve ToolNode's interrupt and graph control propagation contract.
                raise
            except Exception as exc:
                result = f"Tool {tool.name} failed: {exc}"
            return str(result), result

        return StructuredTool.from_function(
            coroutine=invoke,
            name=tool.name,
            description=tool.description,
            args_schema=tool.args_schema,
            response_format="content_and_artifact",
        )

    tool_node = ToolNode([receipt_tool(tool) for tool in tools], handle_tool_errors=lambda exc: f"Tool failed: {exc}")

    async def model(state: AgentLoopState):
        if _duration_exceeded():
            return {
                "messages": [AIMessage(content="Execution time limit reached; no further tool calls were executed.")],
                "rounds": state["rounds"],
                "total_tokens": state["total_tokens"],
                "final": True,
                "pending_calls": [],
                "call_index": 0,
            }
        if max_total_tokens is not None and state["total_tokens"] >= max_total_tokens:
            return {
                "messages": [AIMessage(content="Token budget limit reached; no further tool calls were executed.")],
                "rounds": state["rounds"],
                "total_tokens": state["total_tokens"],
                "final": True,
                "pending_calls": [],
                "call_index": 0,
            }
        final = state["rounds"] >= 3
        result = await invoke_model(chat_model if final else tool_model, state["messages"])
        next_total_tokens = state["total_tokens"] + _extract_total_tokens(result)
        limit_message: str | None = None
        if final:
            limit_message = "Tool round limit reached; no further tool calls were executed."
        elif _duration_exceeded():
            final = True
            limit_message = "Execution time limit reached; no further tool calls were executed."
        elif max_total_tokens is not None and next_total_tokens >= max_total_tokens:
            final = True
            limit_message = "Token budget limit reached; no further tool calls were executed."
        if final and isinstance(result, AIMessage) and result.tool_calls and not result.content:
            result = AIMessage(
                id=result.id,
                content=limit_message or "Tool round limit reached; no further tool calls were executed.",
                usage_metadata=result.usage_metadata,
                response_metadata=result.response_metadata,
            )
        return {
            "messages": [result],
            "rounds": state["rounds"] + 1,
            "total_tokens": next_total_tokens,
            "final": final,
            "pending_calls": [] if final else deepcopy(getattr(result, "tool_calls", []) or []),
            "call_index": 0,
        }

    def route(state: AgentLoopState):
        return "tools" if not state["final"] and getattr(state["messages"][-1], "tool_calls", []) else END

    async def prepare_call(state: AgentLoopState):
        calls = deepcopy(state["pending_calls"])
        index = state["call_index"]
        request = None
        if prepare is not None and index < min(8, len(calls)):
            call = calls[index]
            name = str(call.get("name") or "")
            if name in tool_map:
                args = call.setdefault("args", {})
                schema = tool_map[name].args_schema
                try:
                    if schema is not None and hasattr(schema, "model_validate"):
                        args = schema.model_validate(args).model_dump(include=set(args))
                        call["args"] = args
                    request = await prepare(name, args)
                except Exception as exc:
                    request = {"denied": f"Tool {name} failed: {exc}"}
        return {"pending_calls": calls, "pending_approval": request}

    async def execute(state: AgentLoopState):
        replies: list[ToolMessage] = []
        results: list[dict[str, Any]] = []
        index = state["call_index"]
        # Calls above the execution ceiling receive replies together, with no writes.
        calls = state["pending_calls"][index:] if index >= 8 else state["pending_calls"][index : index + 1]
        for call in calls:
            name = str(call.get("name") or "")
            args = deepcopy(call.get("args") or {})
            call_id = call.get("id") or name
            if index >= 8:
                reply = ToolMessage(
                    content="Tool call not executed: per-round limit of 8 exceeded.", tool_call_id=call_id
                )
            elif _duration_exceeded():
                reply = ToolMessage(
                    content="Tool call not executed: execution time limit reached.", tool_call_id=call_id
                )
            elif name not in tool_map:
                reply = ToolMessage(content=f"Unknown tool: {name}", tool_call_id=call_id)
            else:
                if prepare is not None:
                    # Checkpoints from the previous graph have no preparation channel.
                    request = (
                        deepcopy(state["pending_approval"])
                        if "pending_approval" in state
                        else await prepare(name, args)
                    )
                    denied = await approval(name, args, request)
                else:
                    denied = await approval(name, args)
                if denied is not None:
                    reply = ToolMessage(content=denied, tool_call_id=call_id)
                else:
                    # Sequential calls preserve approval ordering and avoid parallel writes.
                    invocation = {
                        "messages": [AIMessage(content="", tool_calls=[{**call, "id": call_id, "args": args}])]
                    }
                    try:
                        output = await asyncio.wait_for(tool_node.ainvoke(invocation), timeout=timeout)
                        reply = output["messages"][0]
                    except TimeoutError:
                        reply = ToolMessage(
                            content=f"Tool {name} timed out; result may be unknown.", tool_call_id=call_id
                        )
            replies.append(reply)
            entry = {
                "name": name,
                "args": args,
                "result": reply.artifact if reply.artifact is not None else reply.content,
            }
            results.append(entry)
            collected_tool_results.append(entry)
        return {"messages": replies, "tool_results": results, "call_index": index + len(calls)}

    graph = StateGraph(AgentLoopState)
    graph.add_node("model", model)
    graph.add_node("prepare", prepare_call)
    graph.add_node("tools", execute)
    graph.add_edge(START, "model")
    graph.add_conditional_edges("model", route, {"tools": "prepare", END: END})
    graph.add_edge("prepare", "tools")
    graph.add_conditional_edges(
        "tools", lambda state: "prepare" if state["call_index"] < len(state["pending_calls"]) else "model"
    )
    try:
        result = await graph.compile().ainvoke(
            {
                "messages": messages,
                "tool_results": [],
                "rounds": 0,
                "total_tokens": 0,
                "final": False,
                "pending_calls": [],
                "call_index": 0,
                "pending_approval": None,
            },
            config={"recursion_limit": max(1, int(recursion_limit))},
        )
    except GraphRecursionError:
        return AIMessage(content="Graph recursion limit reached; execution stopped."), collected_tool_results
    return result["messages"][-1], result["tool_results"]
