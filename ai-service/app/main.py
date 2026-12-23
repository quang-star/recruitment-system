import asyncio
from contextlib import asynccontextmanager
import logging

from fastapi import FastAPI

from app.shared.api import install_api_conventions
from app.cv.api import router as parsed_cv_router
from app.jd.api import router as parsed_jd_router
from app.task.api import router as task_router
from app.taxonomy.api import router as taxonomy_router
from app.career.api import router as career_router
from app.reprocessing.api import router as reprocessing_router
from app.matching.api import get_matching_runtime_config, router as matching_router
from app.matching.semantic import local_provider

def _warm_matching_model(directory: str) -> None:
    try:
        local_provider(directory).embed(["Java"])
    except Exception:
        logging.getLogger(__name__).warning("Local matching warmup unavailable")


@asynccontextmanager
async def lifespan(app: FastAPI):
    config = get_matching_runtime_config()
    async with asyncio.TaskGroup() as tasks:
        if config.matching_mode == "hybrid" and config.semantic_cache_directory:
            tasks.create_task(asyncio.to_thread(_warm_matching_model, config.semantic_cache_directory))
        yield


app = FastAPI(title="Smart Recruitment AI Service", version="0.0.1", lifespan=lifespan)
install_api_conventions(app)
app.include_router(task_router)
app.include_router(parsed_cv_router)
app.include_router(parsed_jd_router)
app.include_router(taxonomy_router)
app.include_router(career_router)
app.include_router(reprocessing_router)
app.include_router(matching_router)


@app.get("/actuator/health", tags=["system"])
def health() -> dict[str, str]:
    return {"status": "UP"}
