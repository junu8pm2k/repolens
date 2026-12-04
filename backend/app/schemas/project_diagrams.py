from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

DiagramKind = Literal["architecture", "workflow", "sequence", "data", "other"]


class DiagramSource(BaseModel):
    id: UUID
    title: str
    source_type: Literal["project_doc", "knowledge_file"]
    path: str | None = None
    line: int | None = None
    excerpt: str = ""


class ProjectDiagram(BaseModel):
    id: str
    title: str
    description: str = ""
    kind: DiagramKind
    mermaid: str
    origin: Literal["document", "ai"]
    sources: list[DiagramSource]


class ProjectDiagramLibrary(BaseModel):
    document_count: int
    document_diagrams: list[ProjectDiagram]
    generated_diagrams: list[ProjectDiagram]
    ai_status: Literal["empty", "current", "stale"]
    can_generate: bool
    generated_at: datetime | None = None
    model: str | None = None
    index_status: str = "missing"
    last_scan_at: datetime | None = None
    index_error: str | None = None


class DiagramNode(BaseModel):
    id: str = Field(min_length=1, max_length=50)
    label: str = Field(min_length=1, max_length=90)


class DiagramEdge(BaseModel):
    source: str
    target: str
    label: str = Field(default="", max_length=70)


class GeneratedDiagram(BaseModel):
    kind: Literal["architecture", "workflow", "data"]
    title: str = Field(min_length=1, max_length=100)
    description: str = Field(min_length=1, max_length=400)
    nodes: list[DiagramNode] = Field(min_length=2, max_length=14)
    edges: list[DiagramEdge] = Field(min_length=1, max_length=22)
    source_keys: list[str] = Field(min_length=1, max_length=5)


class GeneratedDiagrams(BaseModel):
    diagrams: list[GeneratedDiagram] = Field(min_length=1, max_length=3)
