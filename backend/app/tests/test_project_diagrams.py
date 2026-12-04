from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.routes import project_diagrams as routes
from app.core.config import settings
from app.db.models import Base, Document, Repository
from app.services.project_diagrams import document_diagrams, store_diagrams


def _doc(repo_id, title, content, source_id=None):
    return Document(
        repo_id=repo_id,
        source_type="project_doc",
        source_id=source_id or uuid4(),
        title=title,
        content=content,
        meta={"path": "docs/architecture.md", "start_line": 4},
    )


def test_document_diagrams_support_fences_and_deduplicate_chunks():
    repo_id = uuid4()
    source_id = uuid4()
    sequence = "~~~mermaid\nsequenceDiagram\nClient->>API: 请求\n~~~"
    flow = "```mermaid\nflowchart TD\nA --> B\n```"
    docs = [
        _doc(repo_id, "调用时序", sequence, source_id),
        _doc(repo_id, "重复分块", sequence, source_id),
        _doc(repo_id, "数据流", flow),
        _doc(repo_id, "未结束图块", "```mermaid\nflowchart TD\nA"),
    ]

    result = document_diagrams(docs)

    assert len(result) == 2
    assert {diagram.kind for diagram in result} == {"sequence", "workflow"}
    assert all(diagram.origin == "document" for diagram in result)
    assert all(diagram.sources[0].line == 4 for diagram in result)


@pytest.mark.asyncio
async def test_generated_diagrams_are_cached_and_marked_stale(monkeypatch):
    engine = create_engine(
        "sqlite+pysqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    monkeypatch.setattr(settings, "llm_api_key", "test-key")
    calls = []

    async def fake_generate(self, prompt, payload):
        calls.append(payload)
        return {
            "diagrams": [
                {
                    "title": "项目处理流程",
                    "description": "入口将请求交给处理器。",
                    "kind": "workflow",
                    "nodes": [
                        {"id": "input", "label": '请求 "入口"'},
                        {"id": "output", "label": "处理器"},
                    ],
                    "edges": [
                        {
                            "source": "input",
                            "target": "output",
                            "label": "调用",
                        }
                    ],
                    "source_keys": [payload["sources"][0]["key"]],
                }
            ],
        }

    monkeypatch.setattr(routes.LLMClient, "chat_json", fake_generate)
    with Session(engine) as db:
        repo = Repository(owner="local", name="docs", full_name="local/docs")
        other = Repository(
            owner="local", name="other", full_name="local/other"
        )
        db.add_all([repo, other])
        db.flush()
        repo_id = repo.id
        doc = _doc(repo_id, "处理流程", "入口调用处理器。")
        db.add_all([doc, _doc(other.id, "其他仓库", "其他仓库资料。")])
        db.commit()
        doc_id = doc.id

        first = await routes.refresh_project_diagrams(repo_id, db=db)
        cached = await routes.refresh_project_diagrams(repo_id, db=db)

        assert first.ai_status == cached.ai_status == "current"
        assert len(calls) == 1
        assert len(calls[0]["sources"]) == 1
        assert "请求 ＂入口＂" in first.generated_diagrams[0].mermaid
        assert '-->|"调用"|' in first.generated_diagrams[0].mermaid
        stored_doc = db.get(Document, doc_id)
        stored_doc.content = "入口改为先校验，再调用处理器。"
        db.commit()

        stale = routes.get_project_diagrams(repo_id, db=db)
        assert stale.ai_status == "stale"
        assert stale.generated_diagrams == first.generated_diagrams

        async def invalid_output(self, prompt, payload):
            return {}

        monkeypatch.setattr(routes.LLMClient, "chat_json", invalid_output)
        with pytest.raises(HTTPException) as error:
            await routes.refresh_project_diagrams(repo_id, db=db)
        assert error.value.status_code == 502
        assert routes.get_project_diagrams(repo_id, db=db).generated_diagrams

        monkeypatch.setattr(routes.LLMClient, "chat_json", fake_generate)
        updated = await routes.refresh_project_diagrams(repo_id, db=db)
        assert updated.ai_status == "current"
        assert "先校验" in updated.generated_diagrams[0].sources[0].excerpt
        assert not store_diagrams(
            db,
            repo_id,
            "old-fingerprint",
            first.generated_diagrams,
            settings.llm_model,
            first.generated_at,
        )
        assert (
            routes.get_project_diagrams(repo_id, db=db).ai_status == "current"
        )
