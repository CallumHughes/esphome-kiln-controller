import esphome.config_validation as cv
import esphome.codegen as cg
from esphome.const import CONF_ID, CONF_SENSOR
from esphome.core import CORE
from esphome.components.web_server_base import CONF_WEB_SERVER_BASE_ID
from esphome.components import web_server
from esphome.components import web_server_base
from esphome.components.pid import climate
from esphome.components import time as time_

AUTO_LOAD = ["web_server_base", "pid"]

CONF_TIME_ID = "time_id"
CONF_RECOVERY = "recovery"
CONF_MAX_OUTAGE = "max_outage"
CONF_MAX_TEMPERATURE_DROP = "max_temperature_drop"
CONF_MAX_TEMPERATURE_RISE = "max_temperature_rise"
CONF_MAX_RESUMES = "max_resumes"
CONF_MEASURE_STATE_REQUESTS = "measure_state_requests"

# When an interrupted firing may be resumed. Keep the defaults in step with
# RecoveryLimits in firing_recovery.h and firmware/README.md.
RECOVERY_SCHEMA = cv.Schema(
    {
        cv.Optional(CONF_MAX_OUTAGE, default="60min"): cv.All(
            cv.positive_time_period_seconds,
            cv.Range(max=cv.TimePeriod(hours=24)),
        ),
        cv.Optional(CONF_MAX_TEMPERATURE_DROP, default=150): cv.float_range(
            min=0, max=1400
        ),
        cv.Optional(CONF_MAX_TEMPERATURE_RISE, default=25): cv.float_range(
            min=0, max=1400
        ),
        cv.Optional(CONF_MAX_RESUMES, default=1): cv.int_range(min=0, max=255),
    }
)

kiln_api_ns = cg.esphome_ns.namespace("kiln_api")
KilnApiHandler = kiln_api_ns.class_("KilnApi", cg.Component)

CONFIG_SCHEMA = cv.All(
    # 2026.7.0 is the first release where web_server_idf hands application/json
    # POST bodies to handleBody() (esphome#17433); before that, the schedule
    # endpoint would never see the request body.
    cv.require_esphome_version(2026, 7, 0),
    cv.Schema(
        {
            cv.GenerateID(): cv.declare_id(KilnApiHandler),
            cv.GenerateID(CONF_WEB_SERVER_BASE_ID): cv.use_id(
                web_server_base.WebServerBase
            ),
            cv.GenerateID("kiln"): cv.use_id(
                climate.PIDClimate
            ),
            cv.Required(CONF_TIME_ID): cv.use_id(
                time_.RealTimeClock
            ),
            cv.Optional("ready_temperature", default=50): cv.int_range(min=0, max=1400),
            cv.Optional(CONF_RECOVERY, default={}): RECOVERY_SCHEMA,
            # Device measurement only (#104, #105): log GET /kiln/state timings
            # and free heap, the trace's flash operations and each
            # GET /kiln/firing at DEBUG. Leave off in normal builds.
            cv.Optional(CONF_MEASURE_STATE_REQUESTS, default=False): cv.boolean,
        },
    ).extend(cv.COMPONENT_SCHEMA),
)


async def to_code(config):
    web_base = await cg.get_variable(config[CONF_WEB_SERVER_BASE_ID])
    climate = await cg.get_variable(config["kiln"])
    time = await cg.get_variable(config[CONF_TIME_ID])

    # Watch the PID's own sensor, even if its value stays constant.
    pid = next(c for c in CORE.config["climate"] if c[CONF_ID] == config["kiln"])
    sensor = await cg.get_variable(pid[CONF_SENSOR])
    var = cg.new_Pvariable(config[CONF_ID], web_base, climate, time, sensor)
    await cg.register_component(var, config)

    cg.add(var.set_ready_temperature(config["ready_temperature"]))
    recovery = config[CONF_RECOVERY]
    cg.add(
        var.set_recovery_limits(
            recovery[CONF_MAX_OUTAGE].total_seconds,
            recovery[CONF_MAX_TEMPERATURE_DROP],
            recovery[CONF_MAX_TEMPERATURE_RISE],
            recovery[CONF_MAX_RESUMES],
        )
    )
    if config[CONF_MEASURE_STATE_REQUESTS]:
        cg.add_define("KILN_API_MEASURE_STATE")
