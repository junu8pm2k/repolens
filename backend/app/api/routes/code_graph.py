from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import case, func, or_
from sqlalchemy.orm import Session

from app.db.models import (
    CodeRelation,
    CodeSymbol,
    PullRequest,
    Repository,
    User,
)
from app.db.session import get_db
from app.schemas.code_graph import CodeGraphSearchResponse, CodeSymbolResponse
from app.services.code_analysis import sync_repository_code_analysis
from app.services.code_search import (
    read_code_excerpt,
    repository_checkout_path,
)
from app.services.permissions import require_permission
from app.services.repository_records import repository_records
from app.services.worktree_manager import pr_worktree_path

router = APIRouter()


@router.post("/repos/{repo_id}/code-graph/rebuild")
async def rebuild_code_graph(
    repo_id: UUID,
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("repo:read")),
) -> dict:
    repo = db.get(Repository, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="未找到仓库")
    symbol_count = await sync_repository_code_analysis(db, repo)
    return {"repo_id": str(repo.id), "indexed_symbols": symbol_count}


@router.get(
    "/repos/{repo_id}/code-symbols", response_model=list[CodeSymbolResponse]
)
async def list_code_symbols(
    repo_id: UUID,
    path: str | None = None,
    pr_id: UUID | None = None,
    pr_number: int | None = None,
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("repo:read")),
) -> list[CodeSymbol]:
    query = db.query(CodeSymbol).filter(CodeSymbol.repo_id == repo_id)
    if path:
        query = query.filter(CodeSymbol.path.contains(path))
    if pr_id:
        query = query.filter(CodeSymbol.pr_id == pr_id)
    if pr_number:
        query = query.filter(CodeSymbol.pr_number == pr_number)
    return (
        query.order_by(CodeSymbol.path.asc(), CodeSymbol.start_line.asc())
        .limit(limit)
        .all()
    )


@router.get(
    "/repos/{repo_id}/code-graph/search",
    response_model=CodeGraphSearchResponse,
)
async def search_code_graph(
    repo_id: UUID,
    q: str = Query(default=""),
    pr_id: UUID | None = None,
    pr_number: int | None = None,
    limit: int = Query(default=20, ge=1, le=100),
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("repo:read")),
    scope: Literal["all", "default"] = "all",
    symbol_id: UUID | None = None,
    include_details: bool = True,
) -> dict:
    repo = db.get(Repository, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="未找到仓库")
    text = q.strip()
    query = db.query(CodeSymbol).filter(CodeSymbol.repo_id == repo_id)
    relation_query = db.query(CodeRelation).filter(
        CodeRelation.repo_id == repo_id
    )
    if pr_id:
        query = query.filter(CodeSymbol.pr_id == pr_id)
        relation_query = relation_query.filter(CodeRelation.pr_id == pr_id)
    if pr_number:
        query = query.filter(CodeSymbol.pr_number == pr_number)
        relation_query = relation_query.filter(
            CodeRelation.pr_number == pr_number
        )
    if scope == "default" and not (pr_id or pr_number):
        query = query.filter(
            CodeSymbol.pr_id.is_(None), CodeSymbol.pr_number.is_(None)
        )
        relation_query = relation_query.filter(
            CodeRelation.pr_id.is_(None), CodeRelation.pr_number.is_(None)
        )
        if repo.default_branch:
            query = query.filter(
                or_(
                    CodeSymbol.branch == repo.default_branch,
                    CodeSymbol.branch.is_(None),
                )
            )
            relation_query = relation_query.filter(
                or_(
                    CodeRelation.branch == repo.default_branch,
                    CodeRelation.branch.is_(None),
                )
            )
    if symbol_id is not None:
        query = query.filter(CodeSymbol.id == symbol_id)
    if text:
        keyword = text.lower()
        name = func.lower(CodeSymbol.name)
        path = func.lower(CodeSymbol.path)
        query = query.filter(
            or_(
                name.contains(keyword, autoescape=True),
                path.contains(keyword, autoescape=True),
            )
        ).order_by(
            case(
                (name == keyword, 0),
                (path == keyword, 1),
                (name.startswith(keyword, autoescape=True), 2),
                else_=3,
            )
        )
    total_symbols = query.order_by(None).count()
    symbols = (
        query.order_by(CodeSymbol.path, CodeSymbol.start_line, CodeSymbol.id)
        .limit(limit)
        .all()
    )
    result = {
        "query": text,
        "total_symbols": total_symbols,
        "symbols": symbols,
        "relations": [],
        "documents": [],
    }
    if not symbols or not include_details:
        return result
    symbol_ids = [item.id for item in symbols]
    relation_matches = [
        CodeRelation.source_symbol_id.in_(symbol_ids),
        CodeRelation.target_symbol_id.in_(symbol_ids),
        CodeRelation.target_name.in_([item.name for item in symbols]),
    ]
    if symbol_id is not None:
        relation_matches.append(CodeRelation.path == symbols[0].path)
    rows = (
        relation_query.filter(or_(*relation_matches))
        .order_by(
            CodeRelation.relation_type, CodeRelation.path, CodeRelation.id
        )
        .limit(limit * 4)
        .all()
    )
    result["relations"] = [
        {
            "id": str(row.id),
            "source_symbol_id": str(row.source_symbol_id)
            if row.source_symbol_id
            else None,
            "target_symbol_id": str(row.target_symbol_id)
            if row.target_symbol_id
            else None,
            "source_name": row.source_name,
            "target_name": row.target_name,
            "relation_type": row.relation_type,
            "path": row.path,
            "branch": row.branch,
            "pr_id": str(row.pr_id) if row.pr_id else None,
            "pr_number": row.pr_number,
            "metadata": row.meta or {},
        }
        for row in rows
    ]
    documents = []
    checkout_path = repository_checkout_path(repo)
    selected_pr = None
    if pr_id:
        selected_pr = db.get(PullRequest, pr_id)
    elif pr_number:
        selected_pr = (
            repository_records(db, PullRequest, repo_id)
            .filter(PullRequest.number == pr_number)
            .order_by(PullRequest.id)
            .first()
        )
    if pr_id or pr_number:
        if selected_pr is None or selected_pr.repo_id != repo_id:
            return result
        snapshot_path = pr_worktree_path(repo, selected_pr)
        if not snapshot_path.is_dir():
            return result
        checkout_path = snapshot_path
    if checkout_path.exists():
        line_count = 24 if symbol_id is not None else 7
        snippet_limit = 7_000 if symbol_id is not None else 1_200
        for symbol in symbols:
            if symbol.start_line is None:
                continue
            snippet = read_code_excerpt(
                checkout_path,
                symbol.path,
                symbol.start_line,
                line_count=line_count,
            )
            if not snippet:
                continue
            documents.append(
                {
                    "id": f"workspace:{symbol.path}:{symbol.start_line}",
                    "title": f"{symbol.path}:{symbol.start_line}",
                    "source_id": symbol.path,
                    "path": symbol.path,
                    "symbol": symbol.name,
                    "start_line": symbol.start_line,
                    "end_line": symbol.start_line + snippet.count("\n") - 1,
                    "pr_id": str(selected_pr.id) if selected_pr else None,
                    "pr_number": selected_pr.number if selected_pr else None,
                    "snippet": snippet[:snippet_limit],
                }
            )
    result["documents"] = documents
    return result
