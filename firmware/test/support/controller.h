#pragma once

// A stand-in for what KilnApi does around the FiringStore and FiringRecorder:
// checkpoints, firing ends, the review after a reset, resuming, the trace and events. Keep it in step with
// kiln_api.cpp and kiln_api_http.cpp. apps/simulator/src/kiln.ts does the same.

#include <cmath>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "firing_events.h"
#include "firing_recorder.h"
#include "firing_recovery.h"
#include "firing_store.h"
#include "support/harness.h"
#include "support/memory_storage.h"

namespace test {

using namespace esphome::kiln_api;

struct Controller {
  // KilnApi's CHECKPOINT_INTERVAL
  static constexpr int CHECKPOINT_INTERVAL = 60;
  // TemperatureReading::TIMEOUT_US, in seconds
  static constexpr int READING_TIMEOUT = 30;

  MemoryStorage storage;
  std::unique_ptr<FiringStore> store;
  // the trace's own flash, so its faults don't touch the firing records
  MemoryStorage trace_storage;
  std::unique_ptr<FiringRecorder> recorder;
  Kiln kiln;
  RecoveryLimits limits;
  // unix seconds; 0 while the clock isn't synced
  uint32_t now = 1797600000;
  bool clock_synced = true;
  // the climate's mode: true for HEAT
  bool heating = false;
  int heat_delay = 0;
  std::string name;
  uint32_t firing_id = 0;
  uint8_t resumes = 0;
  uint32_t started_at = 0;
  uint32_t checksum = 0;
  uint32_t uptime = 0;
  std::optional<FiringSummary> summary;
  float peak = 0;
  int countdown = 0;
  // the sensor publishes nothing, so current_temperature keeps its last value
  bool sensor_silent = false;
  // seconds without a usable reading
  int reading_age = 0;

  FiringEvents events;
  // KilnApi::set_ready_temperature()'s default
  float ready_temperature = 50;
  // the events sent so far
  std::vector<std::string> sent;

  Controller() { boot(); }

  uint32_t clock() const { return clock_synced ? now : 0; }

  // KilnApi::fresh_reading_()
  float fresh_reading() const { return reading_age < READING_TIMEOUT ? kiln.current_temperature : NAN; }

  // KilnApi::setup(): heater off, the store read back unless its flash fails
  void boot(bool readable = true) {
    heating = false;
    heat_delay = 0;
    kiln = Kiln{ScheduleRunner{}, kiln.current_temperature};
    name.clear();
    firing_id = 0;
    resumes = 0;
    store = std::make_unique<FiringStore>(storage);
    uptime = 0;
    reading_age = sensor_silent ? READING_TIMEOUT : 0;
    REQUIRE(store->load(&summary) == readable);
    std::optional<StoredFiring> stored;
    if (auto firing = store->interrupted())
      stored = StoredFiring{traced(firing->snapshot), std::nullopt, std::nullopt};
    else if (summary)
      stored = StoredFiring{traced(summary->snapshot), summary->end.ended_at, summary->resumes};
    recorder = std::make_unique<FiringRecorder>(trace_storage);
    recorder->load(stored);
    events = FiringEvents{};
    if (!store->interrupted() && summary)
      events.restored();
  }

  // POST /kiln/schedule once the request is valid; false for a 409
  bool start(std::vector<ScheduleStep> steps, std::string schedule = "test") {
    if (std::isnan(fresh_reading()) || kiln.runner.running() || store->has_pending_end() || store->has_interrupted())
      return false;
    summary.reset();
    started_at = clock();
    kiln.start(std::move(steps));
    name = std::move(schedule);
    peak = kiln.current_temperature;
    resumes = 0;
    firing_id = store->begin({0, clock(), kiln.runner.start_temperature(), name, kiln.runner.steps()});
    checksum = store->snapshot_checksum();
    recorder->begin({firing_id, started_at, checksum}, uptime, kiln.current_temperature,
                    store->recorded(firing_id));
    if (store->recorded(firing_id))
      checkpoint();
    heat_delay = 3;  // two countdown ticks and the mode change
    events.started();
    return true;
  }

  // KilnApi::checkpoint_()
  void checkpoint() {
    const int step = kiln.runner.current_step();
    if (!store->recorded(firing_id) || std::isnan(kiln.current_temperature) || step >= (int) kiln.runner.steps().size())
      return;
    countdown = CHECKPOINT_INTERVAL;
    FiringProgress progress;
    progress.id = firing_id;
    progress.step = step;
    const int hold = kiln.hold_to_save();
    progress.phase = hold > 0 ? FiringPhase::HOLD : FiringPhase::RAMP;
    progress.hold_remaining = hold;
    progress.target_temperature = kiln.target_temperature;
    progress.temperature = kiln.current_temperature;
    progress.peak_temperature = peak;
    progress.saved_at = clock();
    progress.resumes = resumes;
    store->checkpoint(progress);
  }

  void finish_progress(FiringOutcome outcome) {
    if (firing_id) {
      peak = firing_peak(peak, kiln.current_temperature);
      summary = FiringSummary{{firing_id, started_at, kiln.runner.start_temperature(), name, kiln.runner.take_steps(), checksum},
                              {firing_id, outcome, clock(), peak}, uptime, std::nullopt};
    }
    firing_id = 0;
    kiln.reset_progress();
    heat_delay = 0;
    heating = false;
  }

  void end(FiringOutcome outcome) {
    const uint32_t id = firing_id;
    finish_progress(outcome);
    if (id) {
      events.ended(outcome);
      recorder->end(uptime, fresh_reading());
      store->end(id, outcome, clock(), peak);
    }
  }

  // KilnApi::update(). The model publishes a reading every tick unless
  // sensor_silent is set.
  Event update() {
    if (reading_age >= READING_TIMEOUT && (kiln.runner.running() || heating))
      fault();
    const Event event = control();
    events.check_ready(!kiln.runner.running() && !store->has_interrupted() && !heating,
                       summary && summary->recent(clock(), uptime), fresh_reading(), ready_temperature);
    recorder->service(uptime, clock(), fresh_reading());
    for (const FiringEvent sending : events.take())
      sent.push_back(firing_event_name(sending));
    return event;
  }

  // KilnApi::control_()
  Event control() {
    if (store->has_pending_end() || store->has_interrupted()) {
      heating = false;
      return Event::NONE;
    }
    if (!kiln.runner.running())
      return Event::NONE;
    peak = firing_peak(peak, kiln.current_temperature);
    if (heat_delay > 0) {
      heating = --heat_delay == 0;
      return Event::NONE;
    }
    const Event event = kiln.runner.tick(kiln.current_temperature, kiln.target_temperature);
    if (event == Event::HOLD_STARTED)
      events.hold_started();
    if (event == Event::FINISHED) {
      kiln.shut_down = true;
      end(FiringOutcome::COMPLETED);
      return event;
    }
    if (event != Event::NONE || --countdown <= 0)
      checkpoint();
    return event;
  }

  // POST /kiln/schedule/cancel: stops a firing and discards one under review.
  // The heater is off at once here, but on the device at the next update(), so
  // a fault in between reports `fault` as well as `cancelled` there.
  bool cancel() {
    const uint32_t id = firing_id;
    finish_progress(FiringOutcome::CANCELLED);
    if (id) {
      events.ended(FiringOutcome::CANCELLED);
      recorder->end(uptime, fresh_reading());
    }
    const auto reviewed = store->interrupted();
    const bool stopped = store->cancel(id, clock(), peak);
    if (!stopped) {
      if (const auto offered = store->interrupted())
        recorder->offer(traced(offered->snapshot));
    } else if (reviewed) {
      recorder->discard(traced(reviewed->snapshot));
    }
    return stopped;
  }

  // KilnApi::fault_shutdown()
  void fault() {
    const bool heater_only = !firing_id && heating;
    end(FiringOutcome::FAULT);
    if (heater_only)
      events.heater_fault();
  }

  // what /kiln/state reports for the firing under review
  std::optional<RecoveryCheck> review() const {
    auto firing = store->interrupted();
    if (!firing)
      return std::nullopt;
    return check_recovery(*firing, clock(), fresh_reading(), limits);
  }

  // POST /kiln/recovery/resume: nullptr when accepted, else the refusal
  const char *resume(uint32_t id) {
    auto firing = store->interrupted();
    if (!firing)
      return "no interrupted firing";
    if (firing->snapshot.id != id)
      return "interrupted firing has changed";
    if (!check_recovery(*firing, clock(), fresh_reading(), limits).eligible() ||
        !store->resume(id, clock(), kiln.current_temperature))
      return "recovery not available";
    const FiringProgress &progress = *firing->progress;
    kiln.resume(firing->snapshot.steps, firing->snapshot.start_temperature, progress.step,
                progress.phase == FiringPhase::HOLD ? progress.hold_remaining : -1);
    started_at = firing->snapshot.started_at;
    checksum = firing->snapshot.checksum;
    name = firing->snapshot.name;
    firing_id = id;
    resumes = progress.resumes + 1;
    peak = firing_peak(progress.peak_temperature, kiln.current_temperature);
    recorder->resume({traced(firing->snapshot), resumes, progress.saved_at}, uptime, clock());
    countdown = CHECKPOINT_INTERVAL;
    heat_delay = 3;
    events.resumed();
    return nullptr;
  }

  // the first page of the trace of firing `id`, the last one started or loaded
  FiringTrace trace(uint32_t id) const { return recorder->trace({id, started_at, checksum}); }

  // The firing GET /kiln/firing serves, chosen as KilnApi::build_firing_body_()
  // does. `end` is empty while it runs or awaits review.
  struct ServedFiring {
    FiringSnapshot snapshot;
    std::optional<FiringEnd> end;
  };
  ServedFiring served_firing() const {
    if (kiln.runner.running())
      return {{firing_id, started_at, kiln.runner.start_temperature(), name, kiln.runner.steps(), checksum},
              std::nullopt};
    const auto firing = store->interrupted();
    const auto [snapshot, end] = stopped_firing(firing ? &*firing : nullptr, summary ? &*summary : nullptr);
    REQUIRE(snapshot != nullptr);
    return {*snapshot, end ? std::optional(*end) : std::nullopt};
  }
  // the first page of its trace
  FiringTrace served() const { return recorder->trace(traced(served_firing().snapshot)); }

  // /kiln/state's id: the firing's while running, else 0
  uint32_t state_id() const { return kiln.runner.running() ? firing_id : 0; }

  // the interrupted firing's id, or 0
  uint32_t interrupted_id() const {
    auto firing = store->interrupted();
    return firing ? firing->snapshot.id : 0;
  }

  // one second: the control loop, then the kiln's physics with the heater
  // on only in HEAT
  Event tick(const ThermalModel &model) {
    const Event event = update();
    if (!sensor_silent)
      kiln.current_temperature = model.step(kiln.current_temperature, heating ? kiln.target_temperature : 0.0f);
    reading_age = sensor_silent || std::isnan(kiln.current_temperature) ? reading_age + 1 : 0;
    ++uptime;
    ++now;
    return event;
  }

  // the power is off for `seconds`: RAM is lost and the kiln cools, then the
  // controller boots again
  void power_cut(int seconds, const ThermalModel &model) {
    for (int i = 0; i < seconds; i++)
      kiln.current_temperature = model.step(kiln.current_temperature, 0.0f);
    now += seconds;
    boot();
  }
};

}  // namespace test
