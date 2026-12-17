# Finger Agent — Windows Hello Biometric Verification Skills

1. **Inspect First (`check_fingerprint_sensor` / `get_device_identity`):** Check that Windows Hello (`UserConsentVerifierAvailability`) is `Available` and retrieve the active Windows account, computer name, and SID.
2. **Verify via Real OS Prompt (`verify_fingerprint`):** Always invoke the native Windows Hello biometric dialog with a clear `reason`. Never mock, skip, or fabricate a `Verified` status.
3. **Fail Closed:** If Windows returns `Canceled`, `RetriesExhausted`, `DisabledByPolicy`, or `DeviceNotPresent`, refuse the protected step and report the exact OS status clearly.
