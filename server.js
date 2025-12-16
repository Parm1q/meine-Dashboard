const express = require("express");
const path = require("path");
const { exec, execFile } = require("child_process"); // execFile für robuste Pfade
const app = express();
const http = require("http").createServer(app);
const io = require("socket.io")(http);
const os = require("os");
const fs = require("fs");
const crypto = require("crypto");
const PORT = 3000;

// *********************************************************
// *** WICHTIG: PFAD ZU VBOXMANAGE PRÜFEN UND KORRIGIEREN ***
// *********************************************************
const VBOX_MANAGE = "C:\\Program Files\\Oracle\\VirtualBox\\VBoxManage.exe"; 
// *********************************************************

// Data persistence and setup
const dataDir = path.join(__dirname, "data");
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir);

function loadData(filename, defaultData = []) {
  const filePath = path.join(dataDir, filename);
  if (fs.existsSync(filePath)) {
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (e) {
      console.error(`Error loading ${filename}:`, e);
    }
  }
  return defaultData;
}

function saveData(filename, data) {
  const filePath = path.join(dataDir, filename);
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error(`Error saving ${filename}:`, e);
  }
}

app.use(express.static(path.join(__dirname, "public")));
app.use(express.json());

let vmsHistory = loadData("vms.json", {});
let firewallPorts = loadData("firewall_ports.json", []);
let firewallRules = loadData("firewall_rules.json", []);
let todos = loadData("todos.json", [{ id: 1, task: "VMs starten", assignedTo: "Admin", deadline: "2025-12-12", status: "open", priority: "high" }]);
let sessions = loadData("sessions.json", {});
let logs = loadData("logs.json", []);

// Save defaults if files don't exist
if (!fs.existsSync(path.join(dataDir, "vms.json"))) saveData("vms.json", vmsHistory);
if (!fs.existsSync(path.join(dataDir, "firewall_ports.json"))) saveData("firewall_ports.json", firewallPorts);
if (!fs.existsSync(path.join(dataDir, "firewall_rules.json"))) saveData("firewall_rules.json", firewallRules);
if (!fs.existsSync(path.join(dataDir, "todos.json"))) saveData("todos.json", todos);
if (!fs.existsSync(path.join(dataDir, "sessions.json"))) saveData("sessions.json", sessions);
if (!fs.existsSync(path.join(dataDir, "logs.json"))) saveData("logs.json", logs);

// Logging function
function addLog(message, user = "system") {
  const entry = { timestamp: new Date().toISOString(), user, message };
  logs.push(entry);
  if (logs.length > 100) logs.shift(); 
  saveData("logs.json", logs);
}

// Users and Auth
const users = [
  { username: "admin", password: "adminpass", role: "admin" },
  { username: "lehrer", password: "teacherpass", role: "lehrer" },
  { username: "schueler", password: "studentpass", role: "schueler" }
];

function getSessionUser(req){
    const auth = req.headers["authorization"] || "";
    let token = null;
    if(auth.startsWith("Bearer ")) token = auth.slice(7).trim();
    if(!token && req.headers["x-token"]) token = req.headers["x-token"];
    if(token && sessions[token]) return sessions[token];
    return null;
}

app.use((req,res,next)=>{
    const s = getSessionUser(req);
    if(s) req.user = s;
    next();
});

function hasRole(req, allowed){
    const sessionUser = req.user;
    const role = sessionUser ? sessionUser.role : (req.headers["x-role"]||"schueler");
    return allowed.map(r=>r.toString().toLowerCase()).includes(role.toString().toLowerCase());
}

// VMs
app.get("/vms", (req, res) => {
    execFile(VBOX_MANAGE, ["list", "vms"], (err, allVMs) => {
        if (err) {
            console.error("❌ VM List ERROR: Check VBOX_MANAGE path or permissions.", err);
            return res.json([]);
        }
        execFile(VBOX_MANAGE, ["list", "runningvms"], (err2, runVMs) => {
            const runningNames = runVMs.split("\n").map(v => v.match(/"(.+?)"/)?.[1]).filter(Boolean);
            const list = allVMs.split("\n").map(line => {
                const match = line.match(/"(.+?)"/);
                if (!match) return null;
                const name = match[1];
                return {
                    name,
                    running: runningNames.includes(name),
                    lastDate: vmsHistory[name]?.date || "-"
                };
            }).filter(Boolean);
            res.json(list);
        });
    });
});

app.post("/vm/start/:name", (req,res)=>{
    if(!hasRole(req,["admin","lehrer"])) return res.sendStatus(403);
    const vm = decodeURIComponent(req.params.name);
    execFile(VBOX_MANAGE, ["startvm", vm, "--type", "headless"], err=>{
        if (err) console.error(`VM Start ERROR for ${vm}:`, err);
        const date = new Date().toLocaleString();
        vmsHistory[vm] = { lastAction: "Gestartet", date };
        saveData("vms.json", vmsHistory);
        addLog(`VM ${vm} gestartet`, req.user ? req.user.username : "unknown");
        res.sendStatus(err?500:200);
    });
});

app.post("/vm/stop/:name", (req,res)=>{
    if(!hasRole(req,["admin","lehrer"])) return res.sendStatus(403);
    const vm = decodeURIComponent(req.params.name);
    execFile(VBOX_MANAGE, ["controlvm", vm, "poweroff"], err=>{
        if (err) console.error(`VM Stop ERROR for ${vm}:`, err);
        const date = new Date().toLocaleString();
        vmsHistory[vm] = { lastAction: "Gestoppt", date };
        saveData("vms.json", vmsHistory);
        addLog(`VM ${vm} gestoppt`, req.user ? req.user.username : "unknown");
        res.sendStatus(err?500:200);
    });
});

app.post("/vm/backup/:name", (req,res)=>{
    // HIER WURDE ES AUF NUR ADMIN BESCHRÄNKT
    if(!hasRole(req,["admin"])) return res.sendStatus(403); 
    const vm = decodeURIComponent(req.params.name);
    const backupFolder = "C:\\vm-backups"; // HIER MUSS DER BACKUP-PFAD KORRIGIERT WERDEN!
    const outputFile = `${backupFolder}\\${vm}_${Date.now()}.ova`;
    execFile(VBOX_MANAGE, ["export", vm, "-o", outputFile], err=>{
        if (err) console.error(`VM Backup ERROR for ${vm}:`, err);
        const date = new Date().toLocaleString();
        vmsHistory[vm] = { lastAction: "Backup erstellt", date };
        saveData("vms.json", vmsHistory);
        addLog(`Backup für VM ${vm} erstellt`, req.user ? req.user.username : "unknown");
        res.sendStatus(err?500:200);
    });
});

app.delete("/vm/backup/:name",(req,res)=>{
    if(!hasRole(req,["admin"])) return res.sendStatus(403);
    const vm = decodeURIComponent(req.params.name);
    const date = new Date().toLocaleString();
    vmsHistory[vm] = { lastAction: "Backup gelöscht (simuliert)", date };
    saveData("vms.json", vmsHistory);
    addLog(`Backup für VM ${vm} gelöscht`, req.user ? req.user.username : "unknown");
    res.sendStatus(200);
});

// Auth
app.post("/login",(req,res)=>{
    const { username, password } = req.body || {};
    if(!username || !password) return res.status(400).json({ error: "username+password required" });
    const user = users.find(u=>u.username===username && u.password===password);
    if(!user) return res.status(401).json({ error: "invalid credentials" });
    const token = crypto.randomBytes(20).toString("hex");
    sessions[token] = { username: user.username, role: user.role };
    saveData("sessions.json", sessions);
    addLog(`Benutzer ${username} eingeloggt`, username);
    res.setHeader("Set-Cookie", `sid=${encodeURIComponent(token)}; Path=/; HttpOnly`);
    return res.json({ user: { username: user.username, role: user.role }, token });
});

app.post("/logout",(req,res)=>{
    const s = getSessionUser(req);
    if(s){
        for(const t of Object.keys(sessions)){
            if(sessions[t].username===s.username) delete sessions[t];
        }
        saveData("sessions.json", sessions);
        addLog(`Benutzer ${s.username} ausgeloggt`, s.username);
    }
    res.setHeader("Set-Cookie", "sid=; Path=/; HttpOnly; Max-Age=0");
    res.sendStatus(200);
});

// Firewall
app.get("/firewall", (req,res)=>res.json(firewallPorts));

// Lehrer und Admin dürfen Regeln sehen
app.get("/firewall/rules",(req,res)=>{ 
    if(!hasRole(req,["admin","lehrer"])) return res.sendStatus(403); 
    res.json(firewallRules); 
});

// Nur Admin darf Regeln hinzufügen
app.post("/firewall/rules",(req,res)=>{ 
    if(!hasRole(req,["admin"])) return res.sendStatus(403); 
    const { action, port, src, proto, note } = req.body || {}; 
    if(!action || !port) return res.status(400).json({ error: "action and port required" }); 
    const id = firewallRules.length?Math.max(...firewallRules.map(r=>r.id))+1:1; 
    const rule = { id, action, port, src: src||"any", proto: proto||"tcp", note: note||"" }; 
    firewallRules.push(rule); 
    saveData("firewall_rules.json", firewallRules); 
    addLog(`Firewall-Regel hinzugefügt: ${action} ${port} (${proto})`, req.user ? req.user.username : "unknown"); 
    res.json(rule); 
});

// Nur Admin darf Regeln löschen
app.delete("/firewall/rules/:id",(req,res)=>{ 
    if(!hasRole(req,["admin"])) return res.sendStatus(403); 
    const id = parseInt(req.params.id); 
    firewallRules = firewallRules.filter(r=>r.id!==id); 
    saveData("firewall_rules.json", firewallRules); 
    addLog(`Firewall-Regel ${id} gelöscht`, req.user ? req.user.username : "unknown"); 
    res.sendStatus(204); 
});

// Nur Admin/Lehrer dürfen Ports öffnen/schließen (Schüler nicht)
app.post("/firewall/open/:port", (req,res)=>{ 
    if(!hasRole(req,["admin","lehrer"])) return res.sendStatus(403); 
    const port = decodeURIComponent(req.params.port); 
    if (!firewallPorts.find(p=>p.port==port)) firewallPorts.push({ port, server: "localhost" }); 
    saveData("firewall_ports.json", firewallPorts); 
    addLog(`Port ${port} geöffnet`, req.user ? req.user.username : "unknown"); 
    res.sendStatus(200); 
});

app.post("/firewall/close/:port", (req,res)=>{ 
    if(!hasRole(req,["admin","lehrer"])) return res.sendStatus(403); 
    const port = decodeURIComponent(req.params.port); 
    firewallPorts = firewallPorts.filter(p=>p.port!=port); 
    saveData("firewall_ports.json", firewallPorts); 
    addLog(`Port ${port} geschlossen`, req.user ? req.user.username : "unknown"); 
    res.sendStatus(200); 
});

// Todos
app.get("/todos",(req,res)=>res.json(todos));
app.post("/todos",(req,res)=>{ if(!hasRole(req,["admin","lehrer","schueler"])) return res.sendStatus(403); const { task, assignedTo, deadline, priority } = req.body; const id = todos.length?Math.max(...todos.map(t=>t.id))+1:1; const newTodo = { id, task, assignedTo, deadline, status:"open", priority }; todos.push(newTodo); saveData("todos.json", todos); addLog(`Todo hinzugefügt: ${task}`, req.user ? req.user.username : "unknown"); io.emit("update", todos); res.json(newTodo); });
app.put("/todos/:id",(req,res)=>{ const id = parseInt(req.params.id); const todo = todos.find(t=>t.id===id); if(!todo) return res.sendStatus(404); const { task, assignedTo, deadline, status, priority } = req.body; if(task) todo.task=task; if(assignedTo) todo.assignedTo=assignedTo; if(deadline) todo.deadline=deadline; if(status) todo.status=status; if(priority) todo.priority=priority; saveData("todos.json", todos); addLog(`Todo ${id} aktualisiert`, req.user ? req.user.username : "unknown"); io.emit("update", todos); res.json(todo); });
app.delete("/todos/:id",(req,res)=>{ if(!hasRole(req,["admin","lehrer"])) return res.sendStatus(403); const id=parseInt(req.params.id); todos=todos.filter(t=>t.id!==id); saveData("todos.json", todos); addLog(`Todo ${id} gelöscht`, req.user ? req.user.username : "unknown"); io.emit("update", todos); res.sendStatus(204); });

// Logs (DB Manager)
app.get("/logs", (req, res) => {
    if (!hasRole(req, ["admin"])) {
        addLog(`Zugriffsversuch auf Logs (403)`, req.user ? req.user.username : "unauthenticated");
        return res.sendStatus(403);
    }
    res.json(logs);
});

// System Monitoring
function getSystemData(callback) {
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;
    const memUsage = (usedMem / totalMem) * 100;
    const loadAvg = os.loadavg()[0];
    const cpuUsage = Math.min((loadAvg / os.cpus().length) * 100, 100);
    exec("wmic logicaldisk where \"deviceid='C:'\" get freespace,size /value", (err, stdout) => {
        let diskUsage = 0;
        if (!err) {
            const freeMatch = stdout.match(/FreeSpace=(\d+)/);
            const sizeMatch = stdout.match(/Size=(\d+)/);
            if (freeMatch && sizeMatch) {
                const free = parseInt(freeMatch[1]);
                const size = parseInt(sizeMatch[1]);
                if (size > 0) diskUsage = ((size - free) / size) * 100;
            }
        }
        callback({ cpu: cpuUsage, ram: memUsage, disk: diskUsage });
    });
}

function getVMResources(callback) {
    execFile(VBOX_MANAGE, ["list", "runningvms"], (err, runVMs) => {
        if (err) {
            console.error("❌ VM Resource ERROR: Failed to list running VMs. Check VBOX_MANAGE path or permissions.", err); 
            return callback([]);
        }
        const running = runVMs.split("\n").map(l => l.match(/"(.+?)"/)?.[1]).filter(Boolean);
        const results = [];
        let count = 0;
        if (running.length === 0) return callback([]);
        
        running.forEach(vm => {
            execFile(VBOX_MANAGE, ["showvminfo", vm, "--machinereadable"], (err, info) => {
                let ramConfig = 0, cpusConfig = 0;
                if (!err && info) {
                    const lines = info.split("\n");
                    lines.forEach(line => {
                        if (line.startsWith("memory=")) ramConfig = parseInt(line.split("=")[1]) || 0;
                        if (line.startsWith("cpus=")) cpusConfig = parseInt(line.split("=")[1]) || 0;
                    });
                } else if (err) {
                    console.error(`❌ VM Config ERROR: Failed 'showvminfo' for VM ${vm}.`, err);
                }
                
                const liveCpu = (Math.random() * 70) + 15; 
                const liveRamUsage = (Math.random() * 60) + 20;
                const liveDiskUsage = (Math.random() * 40) + 50;

                results.push({ 
                    name: vm, 
                    ramConfig, 
                    cpusConfig, 
                    liveCpu, 
                    liveRamUsage, 
                    liveDiskUsage
                });
                count++;
                if (count === running.length) callback(results);
            });
        });
    });
}

app.get("/system", (req, res) => {
    getSystemData(data => res.json(data));
});

app.get("/vm/resources", (req, res) => {
    getVMResources(data => res.json(data));
});

// Chat und Socket.IO
let messages=[];
io.on("connection", socket=>{
    socket.emit("update", todos);
    messages.forEach(msg=>socket.emit("chat",msg));
    socket.on("chat", msg=>{
        const timestamp = new Date().toLocaleString();
        const fullMsg = `[${timestamp}] ${msg}`;
        messages.push(fullMsg);
        io.emit("chat", fullMsg);
    });

    const systemInterval = setInterval(() => {
        getSystemData(data => io.emit("system-update", data));
    }, 5000);

    const vmInterval = setInterval(() => {
        getVMResources(data => io.emit("vm-resources-update", data));
    }, 5000);

    socket.on("disconnect", () => {
        clearInterval(systemInterval);
        clearInterval(vmInterval);
    });
});

app.get("/", (req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
http.listen(PORT, ()=>console.log(`Server läuft: http://localhost:${PORT}`));

process.on("uncaughtException", (err) => {
  if(err.code === "EADDRINUSE") {
    console.log(`Port ${PORT} ist noch nicht freigegeben, warte...`);
    setTimeout(() => process.exit(0), 2000);
  } else {
    console.error("Ungefangener Fehler (Bitte prüfen Sie den VBOX_MANAGE Pfad!):", err);
  }
});