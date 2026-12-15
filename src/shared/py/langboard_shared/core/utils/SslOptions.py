from ssl import CERT_NONE
from pydantic import Field
from uvicorn.config import SSL_PROTOCOL_VERSION
from ..bootstrap import BaseCommandOptions


class SslOptions(BaseCommandOptions):
    ssl_keyfile: str = Field(default=None, description="SSL key file", short="ssl-key")  # type: ignore
    ssl_certfile: str = Field(default=None, description="SSL certificate file", short="ssl-cert")  # type: ignore
    ssl_keyfile_password: str = Field(default=None, description="SSL keyfile password", short="ssl-pass")  # type: ignore
    ssl_version: int = Field(default=SSL_PROTOCOL_VERSION, description="SSL version", short="ssl-ver")  # type: ignore
    ssl_cert_reqs: int = Field(default=CERT_NONE, description="SSL certificate requirements", short="ssl-reqs")  # type: ignore
    ssl_ca_certs: str = Field(default=None, description="CA certificates file", short="ssl-ca")  # type: ignore
    ssl_ciphers: str = Field(
        default="TLSv1", description="Ciphers to use (see stdlib ssl module's) (default: TLSv1)", short="ssl-cp"
    )  # type: ignore

    def create_ssl_options(self) -> dict:
        return {
            "keyfile": self.ssl_keyfile,
            "certfile": self.ssl_certfile,
            "keyfile_password": self.ssl_keyfile_password,
            "version": self.ssl_version,
            "cert_reqs": self.ssl_cert_reqs,
            "ca_certs": self.ssl_ca_certs,
            "ciphers": self.ssl_ciphers,
        }
