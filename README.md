# 🚀 HANbreaker FUXA SCADA Integration

You can natively integrate your HANbreaker Relay directly into FUXA without needing Node-RED, an MQTT Broker, or writing a single line of code. 

### Step 1: Import the Device
1. Download `hanbreaker-device.json` and `hanbreaker-scripts.json` from this repository.
2. Open FUXA, go to the **Devices** tab.
3. Click the three vertical dots (`⋮`) in the top right, select **Import**, and upload `hanbreaker-device.json`.

### Step 2: Set your IP Address
1. Click the newly created **HANbreaker** device to open its tag list.
2. Find the tag `Config_IP` and click the Edit (pencil) icon.
3. Change the `Init Value` to your relay's IP address (e.g., `192.168.1.50`).
4. Click **OK**.

### Step 3: Import the Scripts
1. Go to the **Scripts** tab (`</>`).
2. Click the three vertical dots (`⋮`) in the top right, select **Import**, and upload `hanbreaker-scripts.json`.
3. The background scripts are now running. Telemetry updates every 3 seconds, and offline events/harmonics sync every 10 seconds!

### Step 4: Add Controls to your Dashboard
1. Go to the **Views** tab and drag a **Switch** widget onto your canvas.
2. Under Properties, set **Variable** to `HANbreaker` -> `Line_1.Relay`.
3. Scroll down to **Events**, click the `+` to add an event:
   * **Event:** `On Change`
   * **Action:** `Run Script`
   * **Script:** `HANbreaker_Control`
   * **Parameters:** Set `lineIndex` to `0` (for Line 1), `cmdType` to `"relay"`, and bind `state` to the Switch's state.