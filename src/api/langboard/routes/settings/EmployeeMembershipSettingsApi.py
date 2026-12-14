"""Native global membership settings; only installation administrators may edit."""

from langboard_shared.core.filter import AuthFilter
from langboard_shared.core.routing import ApiErrorCode, ApiException, AppRouter, BaseFormModel, JsonResponse, form_model
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.models import User
from langboard_shared.security import Auth
from pydantic import Field
from sqlalchemy.exc import IntegrityError


@form_model
class EmployeeMembershipForm(BaseFormModel):
    group_uids: list[str] = Field(max_length=200)
    email_domains: list[str] | None = Field(default=None, max_length=50)
    revision: int | None = Field(default=None, ge=0)


@AppRouter.api.get("/settings/employee-membership", tags=["AppSettings.Identity"])
@AuthFilter.add("admin")
def get_employee_membership(service: DomainService = DomainService.scope()) -> JsonResponse:
    return JsonResponse(content=service.scim_provisioning.get_employee_membership_settings())


@AppRouter.api.put("/settings/employee-membership", tags=["AppSettings.Identity"])
@AuthFilter.add("admin")
def update_employee_membership(
    form: EmployeeMembershipForm, service: DomainService = DomainService.scope(), actor: User = Auth.scope("user")
) -> JsonResponse:
    try:
        return JsonResponse(content=service.scim_provisioning.save_employee_membership_settings(
            form.group_uids, form.email_domains, form.revision, actor.get_uid()
        ))
    except IntegrityError:
        raise ApiException.Conflict_409() from None
    except ValueError:
        raise ApiException.BadRequest_400(ApiErrorCode.VA0000)
