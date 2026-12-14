from langboard import StaffDirectory


def test_only_exact_keycloak_group_and_verified_company_members_are_eligible(monkeypatch):
    calls = []
    path = "/org/example/staff"
    eligible = {"id": "staff", "enabled": True, "emailVerified": True, "email": "staff@example.com"}

    def fetch(url, **kwargs):
        calls.append(url)
        if url.endswith("/token"):
            return {"access_token": "test"}
        if "/group-by-path/" in url:
            return {"path": path, "id": "stable-group"}
        return [
            eligible,
            {**eligible, "id": "guest", "email": "guest@other.example"},
            {**eligible, "id": "inactive", "enabled": False},
            {**eligible, "id": "unverified", "emailVerified": False},
        ]

    monkeypatch.setattr(StaffDirectory, "fetch", fetch)
    issuer, group, members = StaffDirectory.snapshot(
        {
            "issuer": "https://id.example/realms/company",
            "client_id": "staff-reader",
            "client_secret": "test-secret",
            "email_domains": ["example.com"],
            "group_path": path,
        }
    )
    assert issuer == "https://id.example/realms/company"
    assert group == "stable-group"
    assert members == {"staff": eligible}
    assert calls[-1].endswith("/groups/stable-group/members?first=0&max=100")
