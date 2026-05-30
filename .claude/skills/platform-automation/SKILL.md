---
name: platform-automation
description: 광고 시뮬레이터 매체 연동 및 브라우저 자동화 구현 스킬. Meta Business SDK, Google Ads API 연동과 Playwright fallback을 안내한다. API 지원 범위 조사 방법, facebook-business SDK 사용법, Playwright selector 작성 패턴을 포함한다. "Meta API 연동", "Facebook 광고 자동화", "Google Ads 연동", "Playwright 브라우저 자동화", "광고 집행 코드" 요청 시 반드시 이 스킬을 사용할 것.
---

## 목표
공식 API로 최대한 자동화하고, 불가능한 영역만 Playwright로 대체한다. 먼저 API 범위를 조사한 뒤 개발한다.

## API 범위 조사 (개발 전 필수)

새 기능 개발 전 아래 형식으로 조사 후 팀 공유:
```markdown
## [플랫폼] API 지원 범위 조사 — {날짜}
- ✅ 지원: [기능] → SDK 코드 작성
- ❌ 미지원: [기능] → Playwright fallback
- Rate Limit: [수치/시간]
- 필요 권한: [권한 목록]
```

## Meta Business SDK 연동

```python
import os
from facebook_business.api import FacebookAdsApi
from facebook_business.adobjects.adaccount import AdAccount
from facebook_business.adobjects.campaign import Campaign

def init_meta_api():
    FacebookAdsApi.init(access_token=os.environ["META_ACCESS_TOKEN"])

def create_campaign(ad_account_id: str, name: str, objective: str) -> str:
    account = AdAccount(f"act_{ad_account_id}")
    campaign = account.create_campaign(
        fields=[Campaign.Field.id, Campaign.Field.name],
        params={
            "name": name,
            "objective": objective,       # "LINK_CLICKS", "CONVERSIONS" 등
            "status": "PAUSED",           # 안전: 즉시 집행 방지
            "special_ad_categories": []
        }
    )
    return campaign["id"]

def get_campaign_insights(campaign_id: str) -> dict:
    campaign = Campaign(campaign_id)
    insights = campaign.get_insights(fields=[
        "impressions", "clicks", "ctr", "spend"
    ])
    return insights[0] if insights else {}
```

## Playwright Fallback (API 불가 영역)

```python
from playwright.async_api import async_playwright
from datetime import datetime

async def upload_creative_via_browser(creative_text: str, image_path: str):
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        page = await browser.new_page()
        
        await page.goto("https://business.facebook.com/adsmanager")
        
        # aria-label 기준 selector (CSS class 대신 — 더 안정적)
        await page.get_by_role("button", name="광고 만들기").click()
        await page.get_by_label("광고 문구").fill(creative_text)
        
        if image_path:
            await page.get_by_label("미디어 추가").set_input_files(image_path)
        
        # 스크린샷으로 상태 검증 (자동화 로그)
        screenshot_path = f"logs/automation_{datetime.now():%Y%m%d_%H%M%S}.png"
        await page.screenshot(path=screenshot_path)
        
        await browser.close()
        return screenshot_path
```

## 환경 변수 관리

```python
# .env (Git에 커밋하지 말 것)
META_ACCESS_TOKEN=your_token_here
META_AD_ACCOUNT_ID=your_account_id
GOOGLE_ADS_DEVELOPER_TOKEN=your_token_here

# 로드
from dotenv import load_dotenv
load_dotenv()
```

## 검증 체크리스트
- [ ] API 범위 조사 문서 작성 완료 (개발 전)
- [ ] 모든 API 호출이 sandbox 모드에서 먼저 테스트됨
- [ ] Playwright selector가 aria-label 또는 role 기준으로 작성됨
- [ ] 캠페인 생성 시 status="PAUSED" 설정됨
- [ ] 자동화 스크린샷 로그 저장 확인
