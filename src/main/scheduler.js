const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const config = require('./config');

class TaskSchedulerManager {
  constructor() {
    this.taskName = 'Xbox Grid Sync - Automated Artwork Update Shield';
    this.legacyTaskName = 'XboxGridSync-UpdateShield';
    this.tempXmlPath = path.join(os.tmpdir(), 'XboxGridSyncTask.xml');
  }

  isRegistered() {
    return this.getRegisteredTaskName() !== null;
  }

  getRegisteredTaskName() {
    const { spawnSync } = require('child_process');
    try {
      const res = spawnSync('schtasks.exe', ['/Query', '/TN', this.taskName], { encoding: 'utf8', windowsHide: true });
      if (res.status === 0 && (res.stdout.includes(this.taskName) || res.stdout.includes('Xbox Grid Sync'))) {
        return this.taskName;
      }
    } catch (e) {}

    try {
      const resLegacy = spawnSync('schtasks.exe', ['/Query', '/TN', this.legacyTaskName], { encoding: 'utf8', windowsHide: true });
      if (resLegacy.status === 0 && resLegacy.stdout.includes(this.legacyTaskName)) {
        return this.legacyTaskName;
      }
    } catch (e2) {}

    return null;
  }

  getExecutionCommand(exePath = process.execPath) {
    const base = path.basename(exePath).toLowerCase();
    const isDev = base.includes('electron') || base.includes('node');
    if (isDev) {
      const mainScript = path.join(__dirname, 'index.js');
      return {
        exe: exePath,
        args: `"${mainScript}" --restore-silent`
      };
    }
    return {
      exe: exePath,
      args: '--restore-silent'
    };
  }

  getCurrentUserId() {
    try {
      const domain = (process.env.USERDOMAIN || '').trim();
      const user = (process.env.USERNAME || '').trim();
      if (domain && user) return `${domain}\\${user}`;
      if (user) return user;
      const info = os.userInfo();
      if (info && info.username) return info.username;
    } catch (e) {}
    return '';
  }

  _escapeXml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  generateTaskXml(exePath, args = '--restore-silent', options = {}) {
    const { includeEventTrigger = true } = (typeof options === 'object' && options !== null) ? options : {};
    const trimmedExe = String(exePath || '').replace(/^"+|"+$/g, '');
    const safeExe = this._escapeXml(trimmedExe);
    const commandValue = /\s/.test(trimmedExe) ? `&quot;${safeExe}&quot;` : safeExe;
    const safeArgs = this._escapeXml(args);
    const safeWorkDir = this._escapeXml(path.dirname(trimmedExe));
    const currentUser = this.getCurrentUserId();
    const safeUser = currentUser ? this._escapeXml(currentUser) : '';
    const userIdTag = safeUser ? `\n      <UserId>${safeUser}</UserId>` : '';
    const principalUserTag = safeUser ? `\n      <UserId>${safeUser}</UserId>` : '';

    const eventTriggerBlock = includeEventTrigger ? `
    <EventTrigger>
      <Enabled>true</Enabled>
      <Subscription>&lt;QueryList&gt;&lt;Query Id="0" Path="Microsoft-Windows-AppXDeployment-Server/Operational"&gt;&lt;Select Path="Microsoft-Windows-AppXDeployment-Server/Operational"&gt;*[System[(EventID=854)]]&lt;/Select&gt;&lt;/Query&gt;&lt;/QueryList&gt;</Subscription>
      <Delay>PT30S</Delay>
    </EventTrigger>` : '';

    const xml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Xbox Grid Sync automated artwork protection shield against Xbox PC App updates.</Description>
    <URI>\\${this._escapeXml(this.taskName)}</URI>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>${userIdTag}
      <Delay>PT45S</Delay>
      <Repetition>
        <Interval>PT5M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
    </LogonTrigger>
    <LogonTrigger>
      <Enabled>true</Enabled>${userIdTag}
      <Delay>PT2M</Delay>
    </LogonTrigger>${eventTriggerBlock}
  </Triggers>
  <Principals>
    <Principal id="Author">${principalUserTag}
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT5M</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${commandValue}</Command>
      <Arguments>${safeArgs}</Arguments>
      <WorkingDirectory>${safeWorkDir}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>`;
    return xml;
  }

  _writeTempXml(xml) {
    const bom = Buffer.from([0xFF, 0xFE]);
    const xmlBuf = Buffer.from(xml, 'utf16le');
    fs.writeFileSync(this.tempXmlPath, Buffer.concat([bom, xmlBuf]));
  }

  register(exePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, options = {}) {
    const { allowElevation = false } = (typeof options === 'object' && options !== null) ? options : { allowElevation: !!options };
    const { spawnSync } = require('child_process');
    try {
      const { exe, args } = this.getExecutionCommand(exePath);
      const xmlWithEvents = this.generateTaskXml(exe, args, { includeEventTrigger: true });

      // Clean up legacy task if it existed
      try {
        spawnSync('schtasks.exe', ['/Delete', '/TN', this.legacyTaskName, '/F'], { stdio: 'ignore', windowsHide: true });
      } catch (e) {}

      // Write full XML file using UTF-16LE with BOM
      this._writeTempXml(xmlWithEvents);

      let registered = false;

      // Tier 1: Try direct creation with full XML (Event 854 + Logon triggers)
      try {
        const res = spawnSync('schtasks.exe', ['/Create', '/TN', this.taskName, '/XML', this.tempXmlPath, '/F'], { encoding: 'utf8', windowsHide: true });
        if (res.status === 0) {
          registered = this.isRegistered();
        }
      } catch (directErr) {
        // Direct creation without elevation throws Access is denied on Windows 10/11 for EventTriggers
      }

      // Tier 2: Try creating via elevated PowerShell ONLY if explicitly permitted by user interaction
      if (!registered && allowElevation) {
        try {
          const psScript = `Start-Process schtasks.exe -ArgumentList '/Create /TN \"${this.taskName}\" /XML \"${this.tempXmlPath}\" /F' -Verb RunAs -Wait -WindowStyle Hidden`;
          spawnSync('powershell.exe', ['-NoProfile', '-Command', psScript], { stdio: 'ignore', timeout: 15000, windowsHide: true });
          registered = this.isRegistered();
        } catch (elevErr) {
          // UAC declined or unavailable
        }
      }

      // Tier 3: Standard User XML Fallback (Logon 45s + 2m + 5m repeat, battery-safe, quoted path, ZERO UAC)
      if (!registered) {
        try {
          const xmlNoEvents = this.generateTaskXml(exe, args, { includeEventTrigger: false });
          this._writeTempXml(xmlNoEvents);
          const xmlRes = spawnSync('schtasks.exe', ['/Create', '/TN', this.taskName, '/XML', this.tempXmlPath, '/F'], { encoding: 'utf8', windowsHide: true });
          if (xmlRes.status === 0) {
            registered = this.isRegistered();
          }
        } catch (xmlFallbackErr) {
          console.warn('[Scheduler] User-level XML task registration error:', xmlFallbackErr.message);
        }
      }

      // Tier 4: Minimal /SC MINUTE /MO 5 fallback only if XML creation fails
      if (!registered) {
        try {
          const trCommand = `"${exe}" ${args}`.trim();
          const repeatRes = spawnSync('schtasks.exe', [
            '/Create',
            '/SC', 'MINUTE',
            '/MO', '5',
            '/TN', this.taskName,
            '/TR', trCommand,
            '/F'
          ], { encoding: 'utf8', windowsHide: true });
          if (repeatRes.status === 0) {
            registered = this.isRegistered();
          }
        } catch (repeatErr) {
          console.warn('[Scheduler] User-level task registration error:', repeatErr.message);
        }
      }

      try {
        if (fs.existsSync(this.tempXmlPath)) fs.unlinkSync(this.tempXmlPath);
      } catch (e) {}

      if (registered) {
        console.log(`[Scheduler] Successfully registered Windows Task: "${this.taskName}"`);
        config.set('taskSchedulerEnabled', true);
        return {
          success: true,
          message: `Task "${this.taskName}" registered successfully in Windows Task Scheduler.`
        };
      } else {
        throw new Error(`Could not register task "${this.taskName}" in Windows Task Scheduler.`);
      }
    } catch (err) {
      console.warn(`[Scheduler] Could not register scheduled task:`, err.message);
      return { success: false, error: err.message };
    }
  }

  unregister(options = {}) {
    const { allowElevation = false } = (typeof options === 'object' && options !== null) ? options : { allowElevation: !!options };
    const { spawnSync } = require('child_process');
    try {
      try {
        spawnSync('schtasks.exe', ['/Delete', '/TN', this.taskName, '/F'], { stdio: 'ignore', windowsHide: true });
      } catch (e) {}
      try {
        spawnSync('schtasks.exe', ['/Delete', '/TN', this.legacyTaskName, '/F'], { stdio: 'ignore', windowsHide: true });
      } catch (e) {}

      let existingTask = this.getRegisteredTaskName();
      if (existingTask && allowElevation) {
        try {
          const psScript = `Start-Process schtasks.exe -ArgumentList '/Delete /TN \"${existingTask}\" /F' -Verb RunAs -Wait -WindowStyle Hidden`;
          spawnSync('powershell.exe', ['-NoProfile', '-Command', psScript], { stdio: 'ignore', timeout: 20000, windowsHide: true });
        } catch (elevErr) {
          // UAC declined or unavailable
        }
        existingTask = this.getRegisteredTaskName();
      }

      if (existingTask) {
        console.warn(`[Scheduler] Task "${existingTask}" is still registered (elevation may be required to delete).`);
        return {
          success: false,
          error: 'Could not remove the scheduled task. Administrator permission (UAC) is required to remove an elevated task.'
        };
      }

      console.log(`[Scheduler] Successfully deleted Windows Task: "${this.taskName}"`);
      config.set('taskSchedulerEnabled', false);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  testTrigger() {
    const { spawnSync } = require('child_process');
    try {
      let taskToRun = this.getRegisteredTaskName();
      if (!taskToRun) {
        // When testing trigger explicitly, allow elevation if needed to establish the task
        const regRes = this.register(process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, { allowElevation: true });
        if (!regRes.success) {
          return regRes;
        }
        taskToRun = this.getRegisteredTaskName() || this.taskName;
      }

      const runRes = spawnSync('schtasks.exe', ['/Run', '/TN', taskToRun], { encoding: 'utf8', windowsHide: true });
      if (runRes.status === 0) {
        return {
          success: true,
          message: `Successfully executed "${taskToRun}". Headless background restoration executed.`
        };
      } else {
        return {
          success: false,
          error: runRes.stderr || runRes.stdout || `Exit code ${runRes.status}`
        };
      }
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  // Silently upgrade existing non-elevated tasks from older 30m/hourly intervals to 5m
  // without ever downgrading or touching an elevated EventTrigger task that rejects non-elevated updates.
  upgradeExistingTaskIfNeeded(exePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath) {
    const { spawnSync } = require('child_process');
    try {
      const taskName = this.getRegisteredTaskName();
      if (!taskName) return { upgraded: false, reason: 'not_registered' };

      const qRes = spawnSync('schtasks.exe', ['/Query', '/TN', taskName, '/XML'], { encoding: 'utf8', windowsHide: true });
      if (qRes.status !== 0 || !qRes.stdout) {
        return { upgraded: false, reason: 'query_failed' };
      }

      const existingXml = qRes.stdout;
      const isCurrent =
        /<Interval>\s*PT5M\s*<\/Interval>/i.test(existingXml) &&
        /<Delay>\s*PT2M\s*<\/Delay>/i.test(existingXml) &&
        /<DisallowStartIfOnBatteries>\s*false\s*<\/DisallowStartIfOnBatteries>/i.test(existingXml);
      if (isCurrent) {
        return { upgraded: false, reason: 'already_current' };
      }

      const hasEventTrigger = /<EventTrigger[\s>/]/i.test(existingXml);
      const { exe, args } = this.getExecutionCommand(exePath);

      if (hasEventTrigger) {
        // Try non-elevated Tier 1 XML update only; never downgrade an elevated EventTrigger task
        const xml = this.generateTaskXml(exe, args, { includeEventTrigger: true });
        this._writeTempXml(xml);
        try {
          const updRes = spawnSync('schtasks.exe', ['/Create', '/TN', this.taskName, '/XML', this.tempXmlPath, '/F'], {
            encoding: 'utf8',
            windowsHide: true
          });
          if (updRes.status === 0) {
            console.log(`[Scheduler] Upgraded "${this.taskName}" to latest PT45S/PT2M/PT5M XML.`);
            return { upgraded: true, mode: 'xml' };
          }
          return { upgraded: false, reason: 'elevated_untouched' };
        } finally {
          try { if (fs.existsSync(this.tempXmlPath)) fs.unlinkSync(this.tempXmlPath); } catch (e) {}
        }
      }

      // Standard user task without EventTrigger: upgrade via battery-safe XML (zero UAC)
      const xmlNoEvents = this.generateTaskXml(exe, args, { includeEventTrigger: false });
      this._writeTempXml(xmlNoEvents);
      try {
        const xmlRes = spawnSync('schtasks.exe', ['/Create', '/TN', taskName, '/XML', this.tempXmlPath, '/F'], {
          encoding: 'utf8',
          windowsHide: true
        });
        if (xmlRes.status === 0) {
          console.log(`[Scheduler] Upgraded "${taskName}" to battery-safe PT45S/PT2M/PT5M XML.`);
          return { upgraded: true, mode: 'xml_no_events' };
        }
      } finally {
        try { if (fs.existsSync(this.tempXmlPath)) fs.unlinkSync(this.tempXmlPath); } catch (e) {}
      }
      return { upgraded: false, reason: 'update_failed' };
    } catch (err) {
      return { upgraded: false, error: err.message };
    }
  }

  openTaskSchedulerGui() {
    try {
      const { spawn } = require('child_process');
      spawn('cmd.exe', ['/c', 'start', 'taskschd.msc'], { detached: true, stdio: 'ignore' }).unref();
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }
}

module.exports = new TaskSchedulerManager();
