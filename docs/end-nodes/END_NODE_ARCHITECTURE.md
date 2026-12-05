# LCI-SFM — End Node & Device Adapter Architecture

**Status:** Main App MQTT `MQTT_V1` & `LEGACY_V1` Ingestion Implemented; Hardware-Independent Node Registry, Adapters & Firmware Lifecycle Planned (Phases 6–7)

---

## 1. Design Principles

- **Hardware-Independent:** Never assume all End Nodes share the same OS, MCU, transport, or OTA capability.
- **Unique Per-Node Identity:** Every node gets an individual identity, unique Mosquitto credentials (`scripts/provision-mqtt-device.sh`) or client cert, and scoped ACL rules. Zero shared device passwords.
- **Command Truthfulness:** Actuation commands are only `CONFIRMED` after physical state telemetry confirms the target state.

---

## 2. Node Lifecycle State Machine

```mermaid
stateDiagram-v2
  [*] --> DISCOVERED
  DISCOVERED --> PENDING_APPROVAL
  PENDING_APPROVAL --> REGISTERED
  PENDING_APPROVAL --> REJECTED
  REGISTERED --> PROVISIONING
  PROVISIONING --> PROVISIONED
  PROVISIONING --> PROVISION_FAILED
  PROVISIONED --> ONLINE
  ONLINE --> VALIDATED
  VALIDATED --> MANAGED
  MANAGED --> DEGRADED
  DEGRADED --> MANAGED
  MANAGED --> DECOMMISSIONED
```

---

## 3. Device Adapter Interface

Every adapter registers with `adapterManager.js` and declares its supported capabilities explicitly:

```js
// Required Adapter Contract
{
  adapterId: 'esp32-mqtt-v1',      // 'esp32-mqtt-v1' | 'linux-node-agent' | 'generic-sensor' | 'camera-access'
  displayName: 'ESP32 MQTT v1',
  capabilities: {
    discovery: true,
    registration: true,
    authentication: true,
    configuration: true,
    telemetry: true,
    healthMonitoring: true,
    firmwareUpdate: 'ota_conditional', // 'none' | 'manual_only' | 'gateway_assisted' | 'ota_conditional'
    softwareUpdate: false,
    reboot: true,
    diagnostics: true
  }
}
```

### Initial Adapter Categories (Phase 6)
1. **ESP32 Adapter (`esp32-mqtt-v1`):** Maps `lci/v1/d/<device_id>/*` announce/status/telemetry/ack/cmd; OTA enabled only when hardware declares dual-partition rollback bootloader.
2. **Linux Node Agent Adapter (`linux-node-agent`):** For Raspberry Pi / embedded Linux edge nodes with package/service health and signed software updates.
3. **Simple Sensor / Protocol Adapter (`generic-sensor`):** Read-only or gateway-bridged sensors (no firmware OTA; config/threshold management only).
4. **Camera / Access Device Adapter (`camera-access`):** SSRF-hardened snapshot/health integration and RFID/PIN enrollment bridging.

---

## 4. Firmware Capability Tiers (Phase 7)

The GUI displays the exact verified update method per node and never promises universal rollback:
1. **OTA-Capable (Verified Bootloader):** Signed firmware image + checksum + staged rollout + post-boot heartbeat verification.
2. **Gateway-Assisted:** Firmware staged locally and pushed via a local edge gateway.
3. **Configuration-Only:** Supports remote config/threshold updates; firmware updates disabled in UI.
4. **Physical Maintenance Only:** Manual bench flashing required; UI shows version tracking and maintenance instructions only.
