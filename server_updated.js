const express = require("express");
const path = require("path");
const { exec } = require("child_process");
const app = express();
const http = require("http").createServer(app);
const io = require("socket.io")(http);
const PORT = 3000;

app.use(express.static(path.join(__dirname, "public")));
app.use(express.json());

const crypto = require('crypto');

// ----------------------
// Simple users & sessions (in-memory demo)
// ----------------------
const users = [
  { username: 'admin', password: 'adminpass', role: 'admin' },
  { username: 'lehrer', password: 'teacherpass', role: 'lehrer' },
  { username: 'schueler', password: 'studentpass', role: 'schueler' }
];
const sessions = {}; // token -> { username, role }

function getSessionUser(req){
    // Authorization header (Bearer), x-token header, or cookie 'sid'
    const auth = req.headers['authorization'] || '';
    let token = null;
    if(auth.startsWith('Bearer ')) token = auth.slice(7).trim();
    if(!token && req.headers['x-token']) token = req.headers['x-token'];
    if(!token && req.headers.cookie){
        const m = req.headers.cookie.match(/(?:^|; )sid=([^;]+)/);
        if(m) token = decodeURIComponent(m[1]);
    }
    if(token && sessions[token]) return sessions[token];
    return null;
}

// attach user to req if session present
app.use((req,res,next)=>{
    const s = getSessionUser(req);
    if(s) req.user = s;
    next();
});

// ----------------------
// VM-Daten
// ----------------------
let vmsHistory = {}; // { vmName: { lastAction: "...", date: "..." } }

// ----------------------
// Firewall-Daten
// ----------------------
let firewallPorts = []; // [{ port: 8080, server: "localhost" }]

// ----------------------
// Todos
// ----------------------
let todos = [
  { id: 1, task: "VMs starten", assignedTo: "Admin", deadline: "2025-12-12", status: "open", priority: "high" }
];

// ----------------------
// VMs
// ----------------------
function hasRole(req, allowed){
    // prefer authenticated session role
    const sessionUser = req.user;
    const role = sessionUser ? sessionUser.role : (req.headers['x-role']||'schueler');
    return allowed.map(r=>r.toString().toLowerCase()).includes(role.toString().toLowerCase());
}

app.get("/vms", (req, res) => {
    const cmd = `"C:\\Program Files\\Oracle\\VirtualBox\\VBoxManage.exe" list vms`;
    const cmdRunning = `"C:\\Program Files\\Oracle\\VirtualBox\\VBoxManage.exe" list runningvms`;

    exec(cmd, (err, allVMs) => {
        if (err) return res.json([]);
        exec(cmdRunning, (err2, runVMs) => {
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

// ADMIN ONLY
app.post("/vm/start/:name", (req,res)=>{
    if(!hasRole(req,['admin'])) return res.sendStatus(403);
    const vm = decodeURIComponent(req.params.name);
    const cmd = `"C:\\Program Files\\Oracle\\VirtualBox\\VBoxManage.exe" startvm "${vm}" --type headless`;
    exec(cmd, err=>{
        const date = new Date().toLocaleString();
        vmsHistory[vm] = { lastAction: "Gestartet", date };
        res.sendStatus(err?500:200);
    });
});

// ADMIN ONLY
app.post("/vm/stop/:name", (req,res)=>{
    if(!hasRole(req,['admin'])) return res.sendStatus(403);
    const vm = decodeURIComponent(req.params.name);
    const cmd = `"C:\\Program Files\\Oracle\\VirtualBox\\VBoxManage.exe" controlvm "${vm}" poweroff`;
    exec(cmd, err=>{
        const date = new Date().toLocaleString();
        vmsHistory[vm] = { lastAction: "Gestoppt", date };
        res.sendStatus(err?500:200);
    });
});

// ADMIN ONLY
app.post("/vm/backup/:name", (req,res)=>{
    if(!hasRole(req,['admin'])) return res.sendStatus(403);
    const vm = decodeURIComponent(req.params.name);
    const backupFolder = "C:\\vm-backups";
    const cmd = `"C:\\Program Files\\Oracle\\VirtualBox\\VBoxManage.exe" export "${vm}" -o "${backupFolder}\\${vm}_${Date.now()}.ova"`;
    exec(cmd, err=>{
        const date = new Date().toLocaleString();
        vmsHistory[vm] = { lastAction: "Backup erstellt", date };
        res.sendStatus(err?500:200);
    });
});

// Delete backup - ADMIN ONLY
app.delete('/vm/backup/:name',(req,res)=>{
    if(!hasRole(req,['admin'])) return res.sendStatus(403);
    const vm = decodeURIComponent(req.params.name);
    // For now we simulate deletion; in a real system we'd remove files from backup folder
    const date = new Date().toLocaleString();
    vmsHistory[vm] = { lastAction: "Backup gelöscht (simuliert)", date };
    res.sendStatus(200);
});

// ----------------------
// Firewall
// ----------------------
app.get("/firewall", (req,res)=>res.json(firewallPorts));

// ADMIN ONLY
app.post("/firewall/open/:port", (req,res)=>{
    if(!hasRole(req,['admin'])) return res.sendStatus(403);
    const port = decodeURIComponent(req.params.port);
    if (!firewallPorts.find(p=>p.port==port)) firewallPorts.push({ port, server: "localhost" });
    res.sendStatus(200);
});

// ADMIN ONLY
app.post("/firewall/close/:port", (req,res)=>{
    if(!hasRole(req,['admin'])) return res.sendStatus(403);
    const port = decodeURIComponent(req.params.port);
    firewallPorts = firewallPorts.filter(p=>p.port!=port);
    res.sendStatus(200);
});

// ----------------------
// Todos
// ----------------------
app.get("/todos",(req,res)=>res.json(todos));
app.post("/todos",(req,res)=>{
    if(!hasRole(req,['admin','lehrer','schueler'])) return res.sendStatus(403);
    const { task, assignedTo, deadline, priority } = req.body;
    const id = todos.length?Math.max(...todos.map(t=>t.id))+1:1;
    const newTodo = { id, task, assignedTo, deadline, status:"open", priority };
    todos.push(newTodo);
    io.emit("update", todos);
    res.json(newTodo);
});
app.put("/todos/:id",(req,res)=>{
    const id = parseInt(req.params.id);
    const todo = todos.find(t=>t.id===id);
    if(!todo) return res.sendStatus(404);
    const { task, assignedTo, deadline, status, priority } = req.body;
    if(task) todo.task=task;
    if(assignedTo) todo.assignedTo=assignedTo;
    if(deadline) todo.deadline=deadline;
    if(status) todo.status=status;
    if(priority) todo.priority=priority;
    io.emit("update", todos);
    res.json(todo);
});

// ADMIN ONLY
app.delete("/todos/:id",(req,res)=>{
    if(!hasRole(req,['admin'])) return res.sendStatus(403);
    const id=parseInt(req.params.id);
    todos=todos.filter(t=>t.id!==id);
    io.emit("update", todos);
    res.sendStatus(204);
});

// ----------------------
// Chat
// ----------------------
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
});

// ----------------------
// Auth
// ----------------------
app.post('/login',(req,res)=>{
    const { username, password } = req.body || {};
    if(!username || !password) return res.status(400).json({ error: 'username+password required' });
    const user = users.find(u=>u.username===username && u.password===password);
    if(!user) return res.status(401).json({ error: 'invalid credentials' });
    const token = crypto.randomBytes(20).toString('hex');
    sessions[token] = { username: user.username, role: user.role };
    // set cookie for convenience (HttpOnly)
    res.setHeader('Set-Cookie', `sid=${encodeURIComponent(token)}; Path=/; HttpOnly`);
    return res.json({ user: { username: user.username, role: user.role }, token });
});

app.post('/logout',(req,res)=>{
    const s = getSessionUser(req);
    if(s){
        // remove session token(s)
        for(const t of Object.keys(sessions)){
            if(sessions[t].username===s.username) delete sessions[t];
        }
    }
    res.setHeader('Set-Cookie', `sid=; Path=/; HttpOnly; Max-Age=0`);
    res.sendStatus(200);
});

// ----------------------
app.get("/", (req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
http.listen(PORT, ()=>console.log(`Server läuft: http://localhost:${PORT}`));

process.on('uncaughtException', (err) => {
  if(err.code === 'EADDRINUSE') {
    console.log(`Port ${PORT} ist noch nicht freigegeben, warte...`);
    setTimeout(() => process.exit(0), 2000);
  }
});
