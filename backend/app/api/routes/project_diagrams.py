from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.db.models import ProjectDiagramSet, Repository, User
from app.db.session import get_db
from app.schemas.project_diagrams import ProjectDiagram, ProjectDiagramLibrary
from app.services.llm.client import LLMClient
from app.services.permissions import require_permission
from app.services.project_diagrams import (
    DiagramGenerationError,
    document_fingerprint,
    generate_diagrams,
    indexed_documents,
    library_payload,
    store_diagrams,
)

router = APIRouter()


@router.get(
    "/{repo_id}/project-diagrams", response_model=ProjectDiagramLibrary
)
def get_project_diagrams(
    repo_id: UUID,
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("repo:read")),
) -> ProjectDiagramLibrary:
    if db.get(Repository, repo_id) is None:
        raise HTTPException(status_code=404, detail="未找到仓库")
    return library_payload(db, repo_id, indexed_documents(db, repo_id))


@router.post(
    "/{repo_id}/project-diagrams/generate",
    response_model=ProjectDiagramLibrary,
)
async def refresh_project_diagrams(
    repo_id: UUID,
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("agent:run")),
) -> ProjectDiagramLibrary:
    repo = db.get(Repository, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="未找到仓库")
    docs = indexed_documents(db, repo_id)
    if not any(doc.content.strip() for doc in docs):
        raise HTTPException(status_code=409, detail="请先索引项目资料")
    fingerprint = document_fingerprint(docs)
    client = LLMClient()
    saved = db.get(ProjectDiagramSet, repo_id)
    if (
        saved
        and saved.source_fingerprint == fingerprint
        and saved.model == client.model
    ):
        return library_payload(db, repo_id, docs)
    if not client.api_key:
        raise HTTPException(status_code=503, detail="当前未配置生成图解的模型")

    repo_name = repo.full_name
    previous_generation = saved.generated_at if saved else None
    for doc in docs:
        db.expunge(doc)
    db.rollback()
    try:
        diagrams = await generate_diagrams(repo_name, docs, client)
    except DiagramGenerationError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error

    return await run_in_threadpool(
        _save_if_current,
        db,
        repo_id,
        fingerprint,
        diagrams,
        client.model,
        previous_generation,
    )


def _save_if_current(
    db: Session,
    repo_id: UUID,
    fingerprint: str,
    diagrams: list[ProjectDiagram],
    model: str,
    previous_generation: datetime | None,
) -> ProjectDiagramLibrary:
    if db.get(Repository, repo_id) is None:
        raise HTTPException(status_code=404, detail="未找到仓库")
    current_docs = indexed_documents(db, repo_id)
    if document_fingerprint(current_docs) != fingerprint:
        raise HTTPException(
            status_code=409, detail="生成期间资料已更新，请重新生成"
        )
    saved = db.get(ProjectDiagramSet, repo_id)
    if saved and (
        saved.source_fingerprint == fingerprint and saved.model == model
    ):
        return library_payload(db, repo_id, current_docs)

    try:
        stored = store_diagrams(
            db, repo_id, fingerprint, diagrams, model, previous_generation
        )
    except IntegrityError:
        db.rollback()
        stored = False
    if not stored:
        saved = db.get(ProjectDiagramSet, repo_id)
        if (
            saved is None
            or saved.source_fingerprint != fingerprint
            or saved.model != model
        ):
            raise HTTPException(
                status_code=409, detail="图解已在其他请求中变更，请刷新。"
            )
    return library_payload(db, repo_id, indexed_documents(db, repo_id))
