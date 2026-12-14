from typing import Any, Optional, Self
from langboard_shared.core.routing import BaseFormModel, form_model
from langboard_shared.core.routing.Exception import MissingException
from pydantic import BaseModel, model_validator


@form_model
class AuthEmailForm(BaseFormModel):
    is_token: bool
    sign_token: str
    token: Optional[str] = None
    email: Optional[str] = None

    @model_validator(mode="after")
    def check_is_token_or_email(self) -> Self:
        if self.is_token:
            loc = None if self.token else "token"
        else:
            loc = None if self.email else "email"

        if loc:
            raise MissingException("body", loc)

        return self


class AuthEmailResponse(BaseModel):
    token: str
    email: str
    requires_password_setup: bool = False

    @staticmethod
    def api_schema() -> dict[str, Any]:
        return {
            "token": "string",
            "email": "string",
            "requires_password_setup": "bool",
        }


@form_model
class SignInForm(BaseFormModel):
    sign_token: str
    email_token: str
    password: str


@form_model
class FirstLoginPasswordForm(BaseFormModel):
    sign_token: str
    email_token: str
    password: str
