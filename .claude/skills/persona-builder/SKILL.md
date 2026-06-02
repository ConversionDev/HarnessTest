---
name: persona-builder
description: 광고 시뮬레이터 페르소나 빌더 시스템 구현 스킬. 페르소나 스키마 설계, PostgreSQL 저장, FastAPI CRUD, 행동 제약(Behavior Constraint) 주입을 안내한다. "페르소나 구현", "persona 만들어줘", "빌더 개발", "MBTI 주입", "행동 제약 설계", "대표 페르소나 쿼리" 요청 시 반드시 이 스킬을 사용할 것.
---

## 목표
Persona Bleeding 없이 다양한 타겟을 정확히 시뮬레이션할 수 있는 페르소나 시스템을 구현한다.

## Pydantic 모델 (단일 진실 공급원)

Python Pydantic 모델을 단일 진실 공급원으로 정의하고, PostgreSQL 테이블과 API 응답이 이를 따른다.

```python
from pydantic import BaseModel, Field, field_validator
from typing import Literal
import uuid

class BehaviorConstraints(BaseModel):
    max_ad_attention_seconds: int = Field(ge=1, le=30)
    skip_tendency: float = Field(ge=0.0, le=1.0)
    click_trigger: str = Field(min_length=5)
    jargon_tolerance: Literal["low", "medium", "high"]
    price_sensitivity: Literal["low", "medium", "high"]

class Demographics(BaseModel):
    age: int = Field(ge=15, le=80)
    gender: Literal["male", "female", "other"]
    occupation: str
    income_level: Literal["low", "medium", "high"]

class Psychographics(BaseModel):
    mbti: str = Field(pattern=r'^[EI][NS][TF][JP]$')
    interests: list[str] = Field(min_length=1)
    values: list[str] = Field(min_length=1)

class Persona(BaseModel):
    persona_id: uuid.UUID = Field(default_factory=uuid.uuid4)
    name: str
    demographics: Demographics
    psychographics: Psychographics
    behavior_constraints: BehaviorConstraints
    is_representative: bool = False

    @field_validator('behavior_constraints')
    def validate_constraints(cls, v):
        if not v.click_trigger or len(v.click_trigger) < 5:
            raise ValueError("click_trigger must be a specific behavioral rule")
        return v
```

## FastAPI CRUD 라우터

```python
@router.post("/personas", response_model=Persona, status_code=201)
async def create_persona(persona: Persona, db: Session = Depends(get_db)):
    db_persona = PersonaModel(**persona.model_dump())
    db.add(db_persona)
    db.commit()
    return persona

@router.get("/personas/representative", response_model=list[Persona])
async def get_representative_personas(db: Session = Depends(get_db)):
    return db.query(PersonaModel)\
        .filter(PersonaModel.is_representative == True)\
        .limit(3).all()
```

## PostgreSQL 스키마

```sql
CREATE TABLE personas (
    persona_id    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name          VARCHAR(100) NOT NULL,
    demographics  JSONB NOT NULL,
    psychographics JSONB NOT NULL,
    behavior_constraints JSONB NOT NULL,
    is_representative BOOLEAN DEFAULT FALSE,
    created_at    TIMESTAMP DEFAULT NOW()
);

CREATE INDEX idx_representative ON personas(is_representative)
    WHERE is_representative = TRUE;
```

## 행동 제약 작성 기준

| 나쁜 예 (성향 설명) | 좋은 예 (행동 규칙) |
|---------------------|---------------------|
| "급한 성격이다" | "광고를 3초 이상 보지 않고 스킵한다" |
| "가격에 민감하다" | "할인율이 20% 미만이면 관심 없다" |
| "기술 문맹이다" | "전문 용어가 나오면 즉시 이탈한다" |

## 검증 체크리스트
- [ ] behavior_constraints 5개 필드 모두 구체적 행동 규칙으로 작성됨
- [ ] is_representative=true 대표 페르소나 3명 존재 (연령·성별·소득 다양성)
- [ ] Pydantic 모델 ↔ PostgreSQL 테이블 필드명 동기화 확인
- [ ] representative 쿼리 API 응답 시간 < 100ms
