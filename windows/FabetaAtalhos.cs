// Fabeta Atalhos (versão do FBT Deck) - aperta atalhos de teclado do Windows para a ação
// "Atalho do Windows (Teclado)" do Fabeta OBS Plugin.
//
// Mesma API do Fabeta Atalhos original, para o plugin não precisar mudar:
//   GET  http://127.0.0.1:47600/ping  -> {"ok":true}
//   POST http://127.0.0.1:47600/keys  -> corpo {"combo":"LCtrl+F8"}  -> {"ok":true} | {"ok":false,"error":"..."}
//
// Segurança: só aceita pedidos do próprio PC (127.0.0.1), com Host 127.0.0.1/localhost (bloqueia DNS
// rebinding) e, quando o pedido vem de um navegador (cabeçalho Origin), só das origens liberadas com
// --allow-origin (as páginas de plugin do FBT Deck). Sites abertos no navegador são recusados.
//
// Uso: FabetaAtalhos.exe --allow-origin http://127.0.0.1:39196 [--allow-origin ...] [--port 47600] [--parent PID]
// Compilado com o csc do .NET Framework (C# 5), sem dependências.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

[assembly: System.Reflection.AssemblyTitle("Fabeta Atalhos (FBT Deck)")]
[assembly: System.Reflection.AssemblyProduct("FBT Deck Mobile")]
[assembly: System.Reflection.AssemblyCompany("Fabeta Games")]

static class FabetaAtalhos
{
    static readonly List<string> AllowedOrigins = new List<string>();
    static int Port = 47600;
    static readonly object KeyLock = new object();

    [STAThread]
    static int Main(string[] args)
    {
        int parent = 0;
        for (int i = 0; i < args.Length; i++)
        {
            if (args[i] == "--allow-origin" && i + 1 < args.Length) AllowedOrigins.Add(args[++i].TrimEnd('/').ToLowerInvariant());
            else if (args[i] == "--port" && i + 1 < args.Length) int.TryParse(args[++i], out Port);
            else if (args[i] == "--parent" && i + 1 < args.Length) int.TryParse(args[++i], out parent);
        }

        TcpListener listener;
        try
        {
            listener = new TcpListener(IPAddress.Loopback, Port); // só 127.0.0.1: ninguém da rede alcança
            listener.Start();
        }
        catch (SocketException)
        {
            Console.Error.WriteLine("Porta " + Port + " ocupada (outro Fabeta Atalhos já está rodando).");
            return 2;
        }

        // Fecha junto com o FBT Deck.
        if (parent > 0)
        {
            Thread watch = new Thread(delegate ()
            {
                while (true)
                {
                    Thread.Sleep(2000);
                    try { Process p = Process.GetProcessById(parent); if (p.HasExited) Environment.Exit(0); }
                    catch (ArgumentException) { Environment.Exit(0); }
                    catch { }
                }
            });
            watch.IsBackground = true;
            watch.Start();
        }

        Console.WriteLine("Fabeta Atalhos (FBT Deck) na porta " + Port);
        while (true)
        {
            TcpClient client = listener.AcceptTcpClient();
            ThreadPool.QueueUserWorkItem(delegate (object o) { Handle((TcpClient)o); }, client);
        }
    }

    // ---------------- HTTP mínimo ----------------

    static void Handle(TcpClient client)
    {
        using (client)
        {
            try
            {
                client.ReceiveTimeout = 5000;
                client.SendTimeout = 5000;
                NetworkStream ns = client.GetStream();
                string method, path;
                Dictionary<string, string> headers;
                byte[] body;
                if (!ReadRequest(ns, out method, out path, out headers, out body)) return;

                // Defesa extra: só conexões vindas do próprio PC.
                IPEndPoint remote = client.Client.RemoteEndPoint as IPEndPoint;
                if (remote == null || !IPAddress.IsLoopback(remote.Address)) { Reply(ns, 403, null, "{\"ok\":false,\"error\":\"proibido\"}"); return; }

                string host = Header(headers, "host").ToLowerInvariant();
                if (host != "127.0.0.1:" + Port && host != "localhost:" + Port) { Reply(ns, 403, null, "{\"ok\":false,\"error\":\"host recusado\"}"); return; }

                // Navegadores sempre mandam Origin em pedidos de outra origem; aceita só as liberadas.
                string origin = Header(headers, "origin");
                string allowed = null;
                if (origin.Length > 0)
                {
                    if (!AllowedOrigins.Contains(origin.TrimEnd('/').ToLowerInvariant()))
                    {
                        Reply(ns, 403, null, "{\"ok\":false,\"error\":\"origem recusada\"}");
                        return;
                    }
                    allowed = origin;
                }

                string p = path.Split('?')[0];
                if (method == "OPTIONS") { Reply(ns, 204, allowed, null); return; }
                if (method == "GET" && p == "/ping") { Reply(ns, 200, allowed, "{\"ok\":true,\"app\":\"Fabeta Atalhos (FBT Deck)\"}"); return; }
                if (method == "POST" && p == "/keys")
                {
                    string combo = JsonString(Encoding.UTF8.GetString(body), "combo");
                    string error;
                    if (combo == null || combo.Trim().Length == 0) { Reply(ns, 400, allowed, "{\"ok\":false,\"error\":\"Atalho não definido\"}"); return; }
                    if (!PressCombo(combo, out error)) { Reply(ns, 400, allowed, "{\"ok\":false,\"error\":" + JsonQuote(error) + "}"); return; }
                    Reply(ns, 200, allowed, "{\"ok\":true}");
                    return;
                }
                Reply(ns, 404, allowed, "{\"ok\":false,\"error\":\"não encontrado\"}");
            }
            catch { }
        }
    }

    static bool ReadRequest(Stream s, out string method, out string path, out Dictionary<string, string> headers, out byte[] body)
    {
        method = path = null; headers = new Dictionary<string, string>(); body = new byte[0];
        MemoryStream head = new MemoryStream();
        int b, state = 0;
        while ((b = s.ReadByte()) != -1)
        {
            head.WriteByte((byte)b);
            if (head.Length > 16384) return false;
            state = (b == '\r' && (state == 0 || state == 2)) ? state + 1 : (b == '\n' && (state == 1 || state == 3)) ? state + 1 : 0;
            if (state == 4) break;
        }
        if (state != 4) return false;
        string[] lines = Encoding.ASCII.GetString(head.ToArray()).Split(new[] { "\r\n" }, StringSplitOptions.None);
        string[] first = lines[0].Split(' ');
        if (first.Length < 2) return false;
        method = first[0].ToUpperInvariant(); path = first[1];
        for (int i = 1; i < lines.Length; i++)
        {
            int c = lines[i].IndexOf(':');
            if (c > 0) headers[lines[i].Substring(0, c).Trim().ToLowerInvariant()] = lines[i].Substring(c + 1).Trim();
        }
        int len = 0;
        int.TryParse(Header(headers, "content-length"), out len);
        if (len < 0 || len > 4096) return false;
        body = new byte[len];
        int read = 0;
        while (read < len) { int n = s.Read(body, read, len - read); if (n <= 0) return false; read += n; }
        return true;
    }

    static string Header(Dictionary<string, string> h, string name) { string v; return h.TryGetValue(name, out v) ? v : ""; }

    static void Reply(Stream s, int code, string allowOrigin, string json)
    {
        string status = code == 200 ? "OK" : code == 204 ? "No Content" : code == 400 ? "Bad Request" : code == 403 ? "Forbidden" : "Not Found";
        byte[] data = json == null ? new byte[0] : Encoding.UTF8.GetBytes(json);
        StringBuilder sb = new StringBuilder();
        sb.Append("HTTP/1.1 ").Append(code).Append(' ').Append(status).Append("\r\n");
        if (json != null) sb.Append("Content-Type: application/json; charset=utf-8\r\n");
        if (allowOrigin != null)
        {
            sb.Append("Access-Control-Allow-Origin: ").Append(allowOrigin).Append("\r\n");
            sb.Append("Vary: Origin\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\n");
        }
        sb.Append("Content-Length: ").Append(data.Length).Append("\r\nConnection: close\r\n\r\n");
        byte[] h = Encoding.ASCII.GetBytes(sb.ToString());
        s.Write(h, 0, h.Length);
        s.Write(data, 0, data.Length);
        s.Flush();
    }

    // Lê um campo de texto de um JSON simples ({"combo":"LCtrl+F8"}).
    static string JsonString(string json, string key)
    {
        Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
        if (!m.Success) return null;
        return Regex.Unescape(m.Groups[1].Value);
    }

    static string JsonQuote(string s) { return "\"" + (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"") + "\""; }

    // ---------------- Teclado ----------------

    [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint uCode, uint uMapType);
    const uint KEYEVENTF_EXTENDEDKEY = 0x0001, KEYEVENTF_KEYUP = 0x0002;

    static readonly Dictionary<string, byte> Mods = new Dictionary<string, byte>(StringComparer.OrdinalIgnoreCase)
    {
        { "LCtrl", 0xA2 }, { "RCtrl", 0xA3 }, { "Ctrl", 0xA2 }, { "Control", 0xA2 },
        { "LShift", 0xA0 }, { "RShift", 0xA1 }, { "Shift", 0xA0 },
        { "LAlt", 0xA4 }, { "RAlt", 0xA5 }, { "Alt", 0xA4 }, { "AltGr", 0xA5 },
        { "LWin", 0x5B }, { "RWin", 0x5C }, { "Win", 0x5B },
    };

    static readonly Dictionary<string, byte> Named = new Dictionary<string, byte>(StringComparer.OrdinalIgnoreCase)
    {
        { "Space", 0x20 }, { "Enter", 0x0D }, { "Tab", 0x09 }, { "Esc", 0x1B }, { "Escape", 0x1B }, { "Backspace", 0x08 },
        { "Delete", 0x2E }, { "Del", 0x2E }, { "Insert", 0x2D }, { "Ins", 0x2D }, { "Home", 0x24 }, { "End", 0x23 },
        { "PageUp", 0x21 }, { "PgUp", 0x21 }, { "PageDown", 0x22 }, { "PgDn", 0x22 },
        { "Up", 0x26 }, { "Down", 0x28 }, { "Left", 0x25 }, { "Right", 0x27 },
        { "Num+", 0x6B }, { "Num-", 0x6D }, { "Num*", 0x6A }, { "Num/", 0x6F }, { "Num.", 0x6E },
        { "PrintScreen", 0x2C }, { "Pause", 0x13 }, { "CapsLock", 0x14 }, { "ScrollLock", 0x91 }, { "NumLock", 0x90 },
        { "VolumeUp", 0xAF }, { "VolumeDown", 0xAE }, { "VolumeMute", 0xAD },
        { "MediaPlayPause", 0xB3 }, { "MediaNext", 0xB0 }, { "MediaPrev", 0xB1 }, { "MediaStop", 0xB2 },
    };

    // Teclas que no teclado físico ficam no bloco "estendido" (precisam da flag para o Windows entender o lado/posição certo).
    static readonly HashSet<byte> Extended = new HashSet<byte> { 0xA3, 0xA5, 0x5B, 0x5C, 0x2D, 0x2E, 0x24, 0x23, 0x21, 0x22, 0x26, 0x28, 0x25, 0x27, 0x6F, 0x90, 0x2C,
        0xAF, 0xAE, 0xAD, 0xB3, 0xB0, 0xB1, 0xB2 };

    static bool KeyOf(string name, out byte vk)
    {
        vk = 0;
        if (Named.TryGetValue(name, out vk)) return true;
        if (Regex.IsMatch(name, "^[A-Za-z]$")) { vk = (byte)char.ToUpperInvariant(name[0]); return true; }
        if (Regex.IsMatch(name, "^[0-9]$")) { vk = (byte)name[0]; return true; }
        Match f = Regex.Match(name, "^[Ff]([1-9]|1[0-9]|2[0-4])$");
        if (f.Success) { vk = (byte)(0x6F + int.Parse(f.Groups[1].Value)); return true; }
        Match n = Regex.Match(name, "^Num([0-9])$", RegexOptions.IgnoreCase);
        if (n.Success) { vk = (byte)(0x60 + int.Parse(n.Groups[1].Value)); return true; }
        return false;
    }

    static void Key(byte vk, bool up)
    {
        uint flags = (up ? KEYEVENTF_KEYUP : 0) | (Extended.Contains(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
        keybd_event(vk, (byte)MapVirtualKey(vk, 0), flags, UIntPtr.Zero);
    }

    static bool PressCombo(string combo, out string error)
    {
        error = null;
        List<byte> mods = new List<byte>();
        byte main = 0;
        bool hasMain = false;
        // "Num+" usa o próprio "+": separa pelos "+" que não fazem parte do nome da tecla.
        string c = combo.Trim().Replace("Num+", "Num\u0001");
        foreach (string raw in c.Split('+'))
        {
            string part = raw.Trim().Replace("Num\u0001", "Num+");
            if (part.Length == 0) continue;
            byte vk;
            if (Mods.TryGetValue(part, out vk)) { if (!mods.Contains(vk)) mods.Add(vk); continue; }
            if (hasMain) { error = "Só uma tecla além de Ctrl/Shift/Alt/Win: " + combo; return false; }
            if (!KeyOf(part, out main)) { error = "Tecla desconhecida: " + part; return false; }
            hasMain = true;
        }
        if (!hasMain && mods.Count == 0) { error = "Atalho vazio"; return false; }
        lock (KeyLock)
        {
            foreach (byte m in mods) { Key(m, false); Thread.Sleep(8); }
            if (hasMain) { Key(main, false); Thread.Sleep(30); Key(main, true); Thread.Sleep(8); }
            for (int i = mods.Count - 1; i >= 0; i--) { Key(mods[i], true); Thread.Sleep(8); }
        }
        return true;
    }
}
