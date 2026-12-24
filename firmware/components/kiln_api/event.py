"""`event: - platform: kiln_api`: reports a firing's events to Home Assistant."""

import esphome.codegen as cg
import esphome.config_validation as cv
from esphome.components import event

from . import KilnApiHandler

DEPENDENCIES = ["kiln_api"]

CONF_KILN_API_ID = "kiln_api_id"

# Keep in step with firing_event_name() in firing_events.cpp.
EVENT_TYPES = [
    "started",
    "resumed",
    "hold_started",
    "completed",
    "cancelled",
    "fault",
    "ready_to_open",
]

CONFIG_SCHEMA = event.event_schema(icon="mdi:fire").extend(
    {cv.GenerateID(CONF_KILN_API_ID): cv.use_id(KilnApiHandler)}
)


async def to_code(config):
    parent = await cg.get_variable(config[CONF_KILN_API_ID])
    var = await event.new_event(config, event_types=EVENT_TYPES)
    cg.add(parent.set_firing_event(var))
