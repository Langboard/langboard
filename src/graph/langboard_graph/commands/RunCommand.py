from typing import cast
from langboard_shared.core.bootstrap import BaseCommand, BaseCommandOptions
from langboard_shared.core.utils.SslOptions import SslOptions
from langboard_shared.Env import Env
from pydantic import Field
from uvicorn.config import LifespanType


class _BindOptions(BaseCommandOptions):
    uds: str = cast(str, Field(default=None, description="Bind to a UNIX domain socket"))
    workers: int = Field(default=1, description="Number of workers to run")
    lifespan: LifespanType = Field(default="auto", description="Lifespan type: auto, on, off", short="lfsp")  # type: ignore


class RunCommandOptions(SslOptions, _BindOptions):
    if not Env.IS_EXECUTABLE:
        watch: bool = Field(default=False, description="Watch for changes", short="w")  # type: ignore


class RunCommand(BaseCommand):
    @staticmethod
    def is_only_in_dev() -> bool:
        return False

    @property
    def option_class(self) -> type[RunCommandOptions]:
        return RunCommandOptions

    @property
    def command(self) -> str:
        return "run"

    @property
    def positional_name(self) -> str:
        return ""

    @property
    def description(self) -> str:
        return "Run the graph server"

    @property
    def choices(self) -> list[str] | None:
        return None

    @property
    def store_type(self) -> type[bool] | type[str]:
        return bool

    def execute(self, options: RunCommandOptions) -> None:
        self._kwargs["run_app"](options)
