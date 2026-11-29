from pathlib import Path

from fastapi.testclient import TestClient

from planner_api.main import create_app


def _client(tmp_path: Path) -> TestClient:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><div id=root></div>")
    (tmp_path / "assets" / "app.js").write_text("console.log(1)")
    return TestClient(create_app(static_dir=tmp_path))


def test_health(tmp_path: Path) -> None:
    r = _client(tmp_path).get("/api/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"
    assert "default-src 'self'" in r.headers["content-security-policy"]


def test_serves_shell_and_assets(tmp_path: Path) -> None:
    c = _client(tmp_path)
    assert c.get("/").text.startswith("<!doctype html>")
    assert c.get("/scenarios/1").text.startswith("<!doctype html>")
    assert c.get("/assets/app.js").status_code == 200


def test_unknown_api_route_is_404_not_shell(tmp_path: Path) -> None:
    assert _client(tmp_path).get("/api/nope").status_code == 404


def test_no_path_traversal(tmp_path: Path) -> None:
    (tmp_path.parent / "secret.txt").write_text("x")
    r = _client(tmp_path).get("/..%2Fsecret.txt")
    assert r.text != "x"
