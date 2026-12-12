import asyncio
import logging
import socket
import ssl
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formataddr
from functools import lru_cache
from json import loads as json_loads
from typing import get_args
import aiosmtplib
from ....core.domain import BaseDomainService
from ....core.resources import get_resource_path
from ....core.resources.locales.EmailTemplateNames import TEmailTemplateName
from ....Env import Env
from ..MailDeliveryAttemptLog import MailAuditUnavailable, MailDeliveryAttemptLog


class EmailService(BaseDomainService):
    SMTP_DIAGNOSTIC_TIMEOUT_SECONDS = 10

    @staticmethod
    def name() -> str:
        """DO NOT EDIT THIS METHOD"""
        return "email"

    @staticmethod
    def _resolved_smtp_settings() -> dict:
        """Resolve effective SMTP settings: DB override row (id=1) if present, else environment."""
        base = {
            "server": Env.MAIL_SERVER,
            "port": int(Env.MAIL_PORT),
            "starttls": bool(Env.MAIL_STARTTLS),
            "ssl_tls": bool(Env.MAIL_SSL_TLS),
            "sender": Env.MAIL_FROM,
            "from_name": Env.MAIL_FROM_NAME,
            "username": Env.MAIL_USERNAME or "",
            "password": Env.MAIL_PASSWORD or "",
            "source": "environment",
        }
        try:
            import sqlalchemy as sa
            from ....core.db.DbEngine import DbEngine

            engine = DbEngine.get_main_engine()
            with engine.connect() as conn:
                row = conn.execute(
                    sa.text(
                        "SELECT server, port, sender, username, password, starttls, ssl_tls "
                        "FROM mail_smtp_override WHERE id = 1"
                    )
                ).mappings().first()
            if row is not None:
                return {
                    "server": row["server"] or "",
                    "port": int(row["port"]),
                    "starttls": bool(row["starttls"]),
                    "ssl_tls": bool(row["ssl_tls"]),
                    "sender": row["sender"] or "",
                    "from_name": Env.MAIL_FROM_NAME,
                    "username": row["username"] or "",
                    "password": row["password"] or "",
                    "source": "database",
                }
        except Exception:
            pass
        return base

    @staticmethod
    def update_smtp_config(
        *,
        server: str,
        port: int,
        sender: str,
        username: str | None = None,
        password: str | None = None,
        starttls: bool = True,
        ssl_tls: bool = False,
    ) -> dict:
        """Persist runtime SMTP configuration override in DB without exposing credentials."""
        if not server or not 1 <= int(port) <= 65535 or (starttls and ssl_tls):
            raise ValueError("Invalid SMTP configuration")
        current = EmailService._resolved_smtp_settings()
        resolved_username = current["username"] if username is None else username.strip()
        resolved_password = current["password"] if (password is None or password == "") else password

        import sqlalchemy as sa
        from ....core.db.DbEngine import DbEngine

        engine = DbEngine.get_main_engine()
        with engine.begin() as conn:
            conn.execute(
                sa.text(
                    "CREATE TABLE IF NOT EXISTS mail_smtp_override ("
                    "id INTEGER PRIMARY KEY, "
                    "server TEXT NOT NULL, "
                    "port INTEGER NOT NULL, "
                    "sender TEXT NOT NULL, "
                    "username TEXT NOT NULL DEFAULT '', "
                    "password TEXT NOT NULL DEFAULT '', "
                    "starttls BOOLEAN NOT NULL DEFAULT TRUE, "
                    "ssl_tls BOOLEAN NOT NULL DEFAULT FALSE, "
                    "updated_at TIMESTAMP NOT NULL"
                    ")"
                )
            )
            now = datetime.now(timezone.utc).replace(tzinfo=None)
            updated = conn.execute(
                sa.text(
                    "UPDATE mail_smtp_override "
                    "SET server=:server, port=:port, sender=:sender, username=:username, "
                    "password=:password, starttls=:starttls, ssl_tls=:ssl_tls, updated_at=:updated_at "
                    "WHERE id = 1"
                ),
                {
                    "server": server.strip(),
                    "port": int(port),
                    "sender": sender.strip(),
                    "username": resolved_username,
                    "password": resolved_password,
                    "starttls": bool(starttls),
                    "ssl_tls": bool(ssl_tls),
                    "updated_at": now,
                },
            )
            if updated.rowcount == 0:
                conn.execute(
                    sa.text(
                        "INSERT INTO mail_smtp_override "
                        "(id, server, port, sender, username, password, starttls, ssl_tls, updated_at) "
                        "VALUES (1, :server, :port, :sender, :username, :password, :starttls, :ssl_tls, :updated_at)"
                    ),
                    {
                        "server": server.strip(),
                        "port": int(port),
                        "sender": sender.strip(),
                        "username": resolved_username,
                        "password": resolved_password,
                        "starttls": bool(starttls),
                        "ssl_tls": bool(ssl_tls),
                        "updated_at": now,
                    },
                )
        return EmailService.effective_smtp_config()

    @staticmethod
    def smtp_configured() -> bool:
        """Return True when effective SMTP config (DB override or env) has server and sender."""
        cfg = EmailService._resolved_smtp_settings()
        return bool(cfg["server"] and cfg["sender"])

    @staticmethod
    def effective_smtp_config() -> dict:
        """Expose operator-owned configuration without credential values."""
        cfg = EmailService._resolved_smtp_settings()
        return {
            "server": cfg["server"],
            "port": cfg["port"],
            "starttls": cfg["starttls"],
            "ssl_tls": cfg["ssl_tls"],
            "sender": cfg["sender"],
            "username_configured": bool(cfg["username"]),
            "password_configured": bool(cfg["password"]),
            "authentication": "password" if cfg["username"] else "none",
            "source": cfg["source"],
        }

    @staticmethod
    async def diagnose_connection() -> dict:
        """Check the configured transport only; never issue MAIL, RCPT or DATA.

        One deadline bounds the entire probe. Server responses and exception text
        are deliberately excluded from the diagnostic contract.
        """
        stages = {name: {"status": "not_checked", "code": None} for name in ("dns", "tcp", "tls", "auth")}
        result = {
            "checked_at": datetime.now(timezone.utc).isoformat(),
            "success": False,
            "stages": stages,
            "smtp_send_acceptance": "not_checked",
            "inbox_delivery": "not_checked",
        }
        stage = "dns"
        smtp = None
        cfg = EmailService._resolved_smtp_settings()
        try:
            if not cfg["server"] or not 1 <= cfg["port"] <= 65535 or (cfg["starttls"] and cfg["ssl_tls"]):
                stages[stage] = {"status": "failed", "code": "configuration_invalid"}
                return result
            async with asyncio.timeout(EmailService.SMTP_DIAGNOSTIC_TIMEOUT_SECONDS):
                loop = asyncio.get_running_loop()
                await loop.getaddrinfo(cfg["server"], cfg["port"], type=socket.SOCK_STREAM)
                stages["dns"]["status"] = "passed"
                stage = "tcp"
                # Separate the TCP preflight from implicit TLS so a stalled TLS
                # handshake cannot be mislabeled as a TCP timeout. The SMTP
                # session itself remains entirely owned by aiosmtplib.
                _, writer = await asyncio.open_connection(cfg["server"], cfg["port"])
                writer.close()
                await writer.wait_closed()
                stages["tcp"]["status"] = "passed"
                if cfg["ssl_tls"]:
                    stage = "tls"
                smtp = aiosmtplib.SMTP(
                    hostname=cfg["server"],
                    port=cfg["port"],
                    use_tls=cfg["ssl_tls"],
                    start_tls=False,
                    local_hostname="localhost",
                    timeout=EmailService.SMTP_DIAGNOSTIC_TIMEOUT_SECONDS,
                )
                await smtp.connect()
                stages["tcp"]["status"] = "passed"
                stage = "tls"
                if cfg["starttls"]:
                    await smtp.starttls()
                stages["tls"]["status"] = "passed" if cfg["ssl_tls"] or cfg["starttls"] else "skipped"
                stage = "auth"
                if cfg["username"]:
                    await smtp.login(cfg["username"], cfg["password"] or "")
                    stages["auth"]["status"] = "passed"
                else:
                    stages["auth"]["status"] = "skipped"
                result["success"] = True
        except Exception as error:
            causes = []
            cause = error
            while cause is not None and len(causes) < 8:
                causes.append(cause)
                cause = cause.__cause__ or cause.__context__
            if any(isinstance(item, socket.gaierror) for item in causes):
                stage, code = "dns", "dns_failed"
            elif any(isinstance(item, ssl.SSLError) for item in causes):
                stage, code = "tls", "tls_failed"
                stages["tcp"]["status"] = "passed"
            elif isinstance(error, (TimeoutError, aiosmtplib.errors.SMTPTimeoutError)):
                code = "timeout"
            elif isinstance(error, aiosmtplib.errors.SMTPAuthenticationError):
                code = "authentication_failed"
            else:
                code = {
                    "dns": "dns_failed",
                    "tcp": "connection_failed",
                    "tls": "tls_failed",
                    "auth": "authentication_failed",
                }[stage]
            stages[stage] = {"status": "failed", "code": code}
        finally:
            if smtp is not None:
                smtp.close()
        return result

    def send_template(
        self,
        lang: str,
        to: str,
        template_name: TEmailTemplateName,
        formats: dict[str, str],
        *,
        reply_to: str | None = None,
        strict: bool = False,
    ) -> bool:
        """Render and send one localized template through the configured SMTP transport."""

        message = self.prepare_template_message(lang, to, template_name, formats, reply_to=reply_to)
        return self.send_message(message, strict=strict)

    def prepare_template_message(
        self,
        lang: str,
        to: str,
        template_name: TEmailTemplateName,
        formats: dict[str, str],
        *,
        reply_to: str | None = None,
    ) -> EmailMessage:
        subject, template = self.__get_template(
            lang,
            template_name,
            {
                **formats,
                "app_name": Env.PROJECT_NAME.capitalize(),
                "logo_url": f"{Env.PUBLIC_UI_URL}/images/logo.png",
            },
        )

        cfg = EmailService._resolved_smtp_settings()
        message = EmailMessage()
        message["From"] = formataddr((cfg["from_name"], cfg["sender"]))
        message["To"] = to
        message["Subject"] = subject
        if reply_to:
            message["Reply-To"] = reply_to
        message.set_content(template, subtype="html")
        if template_name in get_args(TEmailTemplateName):
            # Historical subject is an owned label, never formatted user input.
            message._langboard_attempt_metadata = {
                "template_name": template_name,
                "trigger": template_name,
                "subject": f"Langboard: {template_name.replace('_', ' ')}",
            }
        return message

    @staticmethod
    def attach_attempt_metadata(
        message: EmailMessage, *, source: str, source_uid: str, linked_ids: dict | None = None
    ) -> None:
        """Attach bounded native provenance without transmitting extra headers."""
        from ....core.types import SnowflakeID

        if source not in {"notification", "notification_digest", "project_activity", "project_activity_digest"}:
            raise ValueError("Invalid mail attempt source")
        if (
            not isinstance(source_uid, str)
            or len(source_uid) != 11
            or not source_uid.isascii()
            or not source_uid.isalnum()
            or SnowflakeID.from_short_code(source_uid) <= 0
        ):
            raise ValueError("Invalid mail attempt source UID")
        allowed = {"notification_id", "project_activity_id", "project_id", "receiver_id", "user_id", "card_id"}
        safe_ids = {
            key: value
            for key, value in (linked_ids or {}).items()
            if key in allowed and type(value) is int and 0 < value <= SnowflakeID.MAX_VALUE
        }
        metadata = dict(getattr(message, "_langboard_attempt_metadata", {}))
        metadata.update(source=source, source_uid=source_uid, linked_ids=safe_ids or None)
        message._langboard_attempt_metadata = metadata

    @staticmethod
    def _attempt_error(error: BaseException) -> tuple[str, str]:
        if isinstance(error, aiosmtplib.errors.SMTPAuthenticationError):
            return "rejected", "authentication_failed"
        if isinstance(
            error,
            (
                aiosmtplib.errors.SMTPDataError,
                aiosmtplib.errors.SMTPRecipientsRefused,
                aiosmtplib.errors.SMTPSenderRefused,
                aiosmtplib.errors.SMTPHeloError,
            ),
        ):
            return "rejected", "smtp_rejected"
        if isinstance(error, ssl.SSLError):
            return "rejected", "tls_failed"
        if isinstance(error, aiosmtplib.errors.SMTPConnectError):
            cause = error
            for _ in range(8):
                if isinstance(cause, ssl.SSLError):
                    return "rejected", "tls_failed"
                cause = cause.__cause__ or cause.__context__
                if cause is None:
                    break
            return "rejected", "connection_failed"
        if isinstance(error, (TimeoutError, aiosmtplib.errors.SMTPTimeoutError)):
            return "unknown", "timeout"
        return "unknown", "transport_error"

    @staticmethod
    async def _send_native(message: EmailMessage):
        """Commit start before the single native invocation; never retry it.

        Missing audit storage prevents sending. Completion write failure leaves
        the started row unknown and preserves the authoritative SMTP result.
        """
        row = MailDeliveryAttemptLog.start(message)
        outcome, code = "unknown", "transport_error"
        cfg = EmailService._resolved_smtp_settings()
        try:
            result = await aiosmtplib.send(
                message,
                hostname=cfg["server"],
                port=int(cfg["port"]),
                username=cfg["username"] or None,
                password=cfg["password"] or None,
                start_tls=cfg["starttls"],
                use_tls=cfg["ssl_tls"],
                timeout=5,
            )
            outcome, code = ("rejected", "smtp_rejected") if result and result[0] else ("accepted", None)
            return result
        except BaseException as error:
            outcome, code = EmailService._attempt_error(error)
            raise
        finally:
            try:
                MailDeliveryAttemptLog.finish(row, outcome, code)
            except Exception:
                # A second send would risk duplicating an accepted message.
                pass

    def send_message(self, message: EmailMessage, *, strict: bool = False) -> bool:
        try:
            asyncio.run(self._send_native(message))
        except Exception:
            logging.getLogger(__name__).exception("Email send_message failed")
            if Env.ENVIRONMENT == "development" and not strict:
                return True
            return False
        return True

    @staticmethod
    async def send_test_message(recipient: str) -> dict:
        """Submit exactly once; SMTP acceptance never proves inbox delivery.

        Native send includes session cleanup. A lost response (including during
        cleanup) cannot establish rejection, so uncertain results must not retry.
        """
        result = {
            "checked_at": datetime.now(timezone.utc).isoformat(),
            "smtp_send_acceptance": "failed",
            "inbox_delivery": "not_checked",
            "code": None,
        }
        submission_started = False
        cfg = EmailService._resolved_smtp_settings()
        try:
            if (
                not cfg["server"]
                or not cfg["sender"]
                or not 1 <= int(cfg["port"]) <= 65535
                or (cfg["starttls"] and cfg["ssl_tls"])
            ):
                result["code"] = "configuration_invalid"
                return result
            message = EmailMessage()
            message["From"] = formataddr((cfg["from_name"], cfg["sender"]))
            message["To"] = recipient
            message["Subject"] = "Langboard SMTP test message"
            message.set_content(
                "This test message was explicitly requested by a Langboard administrator. "
                "No action is required. SMTP acceptance does not confirm inbox delivery."
            )
            message._langboard_attempt_metadata = {"trigger": "smtp_test", "subject": "Langboard SMTP test message"}
            # One total deadline also bounds multi-stage SMTP stalls.
            submission_started = True
            async with asyncio.timeout(15):
                refused, _ = await EmailService._send_native(message)
            result["smtp_send_acceptance"] = "failed" if refused else "accepted"
            result["code"] = "smtp_rejected" if refused else None
        except MailAuditUnavailable:
            result["code"] = "audit_storage_unavailable"
        except aiosmtplib.errors.SMTPAuthenticationError:
            result["code"] = "authentication_failed"
        except (
            aiosmtplib.errors.SMTPDataError,
            aiosmtplib.errors.SMTPRecipientsRefused,
            aiosmtplib.errors.SMTPSenderRefused,
            aiosmtplib.errors.SMTPHeloError,
        ):
            result["code"] = "smtp_rejected"
        except ssl.SSLError:
            result["code"] = "tls_failed"
        except aiosmtplib.errors.SMTPConnectError as error:
            cause = error
            tls_failure = False
            for _ in range(8):
                if isinstance(cause, ssl.SSLError):
                    tls_failure = True
                    break
                cause = cause.__cause__ or cause.__context__
                if cause is None:
                    break
            result["code"] = "tls_failed" if tls_failure else "connection_failed"
        except ValueError:
            result["smtp_send_acceptance"] = "unknown" if submission_started else "failed"
            result["code"] = "transport_error" if submission_started else "configuration_invalid"
        except Exception as error:
            result["smtp_send_acceptance"] = "unknown"
            result["code"] = (
                "timeout"
                if isinstance(error, (TimeoutError, aiosmtplib.errors.SMTPTimeoutError))
                else "transport_error"
            )
        return result

    @staticmethod
    @lru_cache(maxsize=64)
    def _load_template_assets(resolved_lang: str, template_name: TEmailTemplateName) -> tuple[str, str]:
        locale_path = get_resource_path("locales", resolved_lang)
        if not (locale_path / "lang.json").is_file() or not (locale_path / f"{template_name}_email.html").is_file():
            locale_path = get_resource_path("locales", "en-US")
        template_path = locale_path / f"{template_name}_email.html"
        lang_path = locale_path / "lang.json"

        locale = json_loads(lang_path.read_text())
        subject_template: str = locale["subjects"][template_name]
        body_template: str = template_path.read_text()
        return subject_template, body_template

    def __get_template(self, lang: str, template_name: TEmailTemplateName, formats: dict[str, str]) -> tuple[str, str]:
        from ..EmailDigestHelper import normalize_email_lang

        resolved_lang = normalize_email_lang(lang)
        subject_template, body_template = self._load_template_assets(resolved_lang, template_name)
        subject = self.__create_subject(subject_template.format_map(formats))
        template = body_template.format_map(formats)

        return subject, template

    def __create_subject(self, subject: str) -> str:
        return f"[{Env.PROJECT_NAME.capitalize()}] {subject}"
