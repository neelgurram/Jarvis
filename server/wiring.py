"""Module wiring — every subsystem plugs in here at startup.

Each module is imported defensively: a fault in one subsystem degrades that
capability, it never takes JARVIS offline (master plan: graceful fallback).
"""
from __future__ import annotations

import logging

from .config import settings

log = logging.getLogger("jarvis.wiring")

memory = None
budget = None
router = None
resource_monitor = None
smart_home = None
lecture = None
study = None
lab = None
tutor = None
teaching = None
style_clone = None
voice_pipeline = None
proactive = None
computer_control = None
desktop_control = None
research = None
simulation = None
scenario = None
design_loop = None
code_lab = None
rnd_mode = None
design = None
edit_store = None
agent = None


async def startup(bus) -> None:
    global memory, budget, router, resource_monitor, smart_home, lab, tutor, lecture, study, \
        teaching, style_clone, voice_pipeline, proactive, computer_control, \
        desktop_control, research, simulation, scenario, design_loop, code_lab, \
        rnd_mode, design, edit_store, agent

    import asyncio

    bus.attach_loop(asyncio.get_running_loop())

    from . import conversation

    try:
        from .memory import Memory

        memory = Memory(settings.db_path)
        conversation.memory = memory
    except Exception:
        log.exception("memory layer failed to start")

    try:
        from .budget import BudgetGovernor

        budget = BudgetGovernor(bus)
    except Exception:
        log.exception("budget governor failed to start")

    try:
        from .llm_router import Router

        router = Router(budget)
        await router.startup()
        conversation.router = router
    except Exception:
        log.exception("LLM router failed to start")

    try:
        from .style_clone import StyleClone

        style_clone = StyleClone(memory, bus)
        conversation.style_clone = style_clone
    except Exception:
        log.exception("style clone failed to start")

    try:
        from .tutor import Tutor

        tutor = Tutor(memory, router, bus)
        conversation.tutor = tutor
    except Exception:
        log.exception("tutor failed to start")

    try:
        from .teaching import Teaching

        teaching = Teaching(memory, router, bus)
    except Exception:
        log.exception("teaching engine failed to start")

    try:
        from .research import Research

        research = Research(memory, router, bus)
    except Exception:
        log.exception("research engine failed to start")

    try:
        from .scenario import ScenarioEngine

        scenario = ScenarioEngine(memory, router, bus)
    except Exception:
        log.exception("scenario engine failed to start")

    try:
        from .simulation import Simulation

        simulation = Simulation(memory, router, bus)
    except Exception:
        log.exception("simulation engine failed to start")

    try:
        # DESIGN LOOP — carries the last tested design forward, applies a
        # natural-language change, and re-runs the test. Built AFTER scenario +
        # simulation so its re-run can reuse the already-wired ScenarioEngine.
        from .design_loop import DesignLoop

        design_loop = DesignLoop(memory, bus)
    except Exception:
        log.exception("design loop failed to start")

    try:
        from .code_lab import CodeLab

        code_lab = CodeLab(memory, router, bus)
    except Exception:
        log.exception("code lab failed to start")

    try:
        from .molecule_display import MoleculeDisplay

        MoleculeDisplay(memory, router, bus)
    except Exception:
        log.exception("molecule display failed to start")

    try:
        # DIY RECIPES — "how do I make this with cheap stuff from CVS": a real
        # shopping list and steps, with an honest note on what it can't do.
        from .diy_recipe import DIYRecipes

        DIYRecipes(memory, router, bus)
    except Exception:
        log.exception("DIY recipes failed to start")

    try:
        # DESIGN ENGINE — designs a functional, part-by-part 3D model of anything
        # the user describes, runs real first-order physics on it, and exports a
        # printable STL. Subscribes to design.request.
        from .design import DesignEngine

        design = DesignEngine(memory, router, bus)
    except Exception:
        log.exception("design engine failed to start")

    try:
        # UNIVERSAL EDIT LAYER persistence — edit.save from the browser's edit
        # mode. Constructed after the design engine so an edited design spec can
        # be re-exported to STL through it.
        from .edit_save import EditStore

        edit_store = EditStore(bus)
    except Exception:
        log.exception("edit store failed to start")

    try:
        # R&D MODE — smart router over the engines above (research, simulation,
        # code_lab, molecule_display). Constructed AFTER them so every dispatch
        # target is already subscribed to its topic.
        from .rnd_mode import RnDMode

        rnd_mode = RnDMode(memory, router, bus)
    except Exception:
        log.exception("R&D mode failed to start")

    try:
        from .resource_monitor import ResourceMonitor

        resource_monitor = ResourceMonitor(bus, settings)
        resource_monitor.start()
    except Exception:
        log.exception("resource monitor failed to start")

    try:
        from .smart_home import SmartHome

        smart_home = SmartHome(bus)
    except Exception:
        log.exception("smart home failed to start")

    try:
        from .lecture import Lecture

        lecture = Lecture(router=router, memory=memory)
        log.info("class assistant online — lecture capture + note taking")
    except Exception:
        log.exception("class assistant failed to start")

    try:
        from .study import Study

        study = Study(memory=memory, router=router)
        log.info("study engine online — spaced repetition + retrieval practice")
    except Exception:
        log.exception("study engine failed to start")

    try:
        from .lab import Lab

        lab = Lab(bus)
    except Exception:
        log.exception("lab failed to start")

    try:
        from .tools import builtin  # registers built-in tools

        builtin.wire(bus)
    except Exception:
        log.exception("tool registry failed to start")

    try:
        # CAPABILITY TOOLS — the real engines above, exposed to the model as a
        # menu it can choose from. Wired after them so every target topic
        # already has a subscriber when the agent starts calling.
        from .tools import capabilities

        capabilities.wire(bus)
    except Exception:
        log.exception("capability tools failed to start")

    try:
        from .whiteboard_store import WhiteboardStore

        WhiteboardStore(memory, bus)
    except Exception:
        log.exception("whiteboard store failed to start")

    try:
        from .app_window import AppWindowLauncher

        AppWindowLauncher(bus)
    except Exception:
        log.exception("app-window launcher failed to start")

    try:
        from .computer_control import ComputerControl

        computer_control = ComputerControl(bus)
    except Exception:
        log.exception("computer control failed to start")

    try:
        from .desktop_control import DesktopControl

        desktop_control = DesktopControl(bus)
    except Exception:
        log.exception("desktop control failed to start")

    try:
        from .proactive import Proactive

        proactive = Proactive(bus, memory, settings)
    except Exception:
        log.exception("proactive engine failed to start")

    try:
        if settings.voice_enabled:
            from .voice.pipeline import VoicePipeline

            voice_pipeline = VoicePipeline(bus, settings, resource_monitor)
            voice_pipeline.start()
        else:
            log.info("voice pipeline disabled (JARVIS_VOICE=0)")
    except Exception:
        log.exception("voice pipeline failed to start")

    try:
        # THE AGENT — built LAST so the full tool catalogue (built-ins, desktop
        # control, capabilities, per-engine tools) is already registered.
        from .agent import Agent
        from .tools import registry

        agent = Agent(memory, router, bus)
        conversation.agent = agent
        log.info("agent online — %d tools available", len(registry))
    except Exception:
        log.exception("agent failed to start — falling back to plain chat")

    conversation.wire()
    log.info("wiring complete")


async def shutdown() -> None:
    if resource_monitor:
        resource_monitor.stop()
    if lab:
        lab.stop()
    if voice_pipeline:
        voice_pipeline.stop()


def _tool_count() -> int:
    try:
        from .tools import registry

        return len(registry)
    except Exception:
        return 0


async def status_snapshot() -> dict:
    return {
        "name": "JARVIS",
        "user": settings.user_name,
        "memory": bool(memory),
        "router": router.describe() if router else None,
        "agent": bool(agent),
        "tools": _tool_count(),
        "budget": budget.status() if budget else None,
        "resources": resource_monitor.snapshot() if resource_monitor else None,
        "voice": voice_pipeline.status() if voice_pipeline else None,
    }
