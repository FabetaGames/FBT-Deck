// FBT Deck Mobile - app da bandeja do Windows.
// Inicia o host (node.exe embutido) escondido, mostra um ícone perto do relógio
// e encerra tudo junto ao sair. Compilado com o csc do .NET Framework (C# 5).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: System.Reflection.AssemblyTitle("FBT Deck Mobile")]
[assembly: System.Reflection.AssemblyProduct("FBT Deck Mobile")]
[assembly: System.Reflection.AssemblyCompany("Fabeta Games")]

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        bool first;
        using (Mutex m = new Mutex(true, "FBTDeckMobile.Tray", out first))
        {
            if (!first)
            {
                // Já está aberto: só abre a configuração.
                TrayApp.OpenUrl(TrayApp.ConfigUrl(TrayApp.ReadConfig(TrayApp.DataDir())));
                return;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            bool quiet = Array.IndexOf(args, "--minimizado") >= 0;
            Application.Run(new TrayApp(quiet));
        }
    }
}

class TrayApp : ApplicationContext
{
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const string RunName = "FBT Deck Mobile";

    readonly string appDir;
    readonly string dataDir;
    readonly string logFile;
    readonly NotifyIcon tray;
    readonly ToolStripMenuItem phoneItem;
    readonly ToolStripMenuItem pinItem;
    readonly ToolStripMenuItem autoItem;
    readonly System.Windows.Forms.Timer readyTimer;
    readonly Control ui; // para voltar à thread da interface a partir de eventos do processo
    readonly object logLock = new object();
    readonly List<DateTime> crashes = new List<DateTime>();
    readonly Queue<string> lastLines = new Queue<string>();
    Process host;
    bool quitting;
    bool firstRun;
    bool quiet;

    public TrayApp(bool quiet)
    {
        this.quiet = quiet;
        appDir = AppDomain.CurrentDomain.BaseDirectory;
        dataDir = DataDir();
        firstRun = !File.Exists(Path.Combine(dataDir, "config.json"));
        Directory.CreateDirectory(dataDir);
        logFile = Path.Combine(dataDir, "fbtdeck.log");

        ui = new Control();
        ui.CreateControl();
        IntPtr forceHandle = ui.Handle;

        ContextMenuStrip menu = new ContextMenuStrip();
        ToolStripMenuItem open = new ToolStripMenuItem("Abrir configuração", null, delegate { OpenConfig(); });
        open.Font = new Font(open.Font, FontStyle.Bold);
        menu.Items.Add(open);
        menu.Items.Add(new ToolStripMenuItem("Conectar celular (QR code)", null, delegate { OpenUrl(ConfigUrl(ReadConfig(dataDir)) + "#qr"); }));
        menu.Items.Add(new ToolStripSeparator());
        phoneItem = new ToolStripMenuItem("No celular: ...", null, delegate { CopyAddress(); });
        phoneItem.ToolTipText = "Clique para copiar o endereço";
        pinItem = new ToolStripMenuItem("PIN: ...");
        pinItem.Enabled = false;
        menu.Items.Add(phoneItem);
        menu.Items.Add(pinItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(new ToolStripMenuItem("Abrir pasta de plugins", null, delegate { OpenPluginsFolder(); }));
        autoItem = new ToolStripMenuItem("Iniciar com o Windows", null, delegate { ToggleAutostart(); });
        menu.Items.Add(autoItem);
        menu.Items.Add(new ToolStripMenuItem("Reiniciar", null, delegate { Restart(); }));
        menu.Items.Add(new ToolStripMenuItem("Ver log", null, delegate { OpenUrl(logFile); }));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(new ToolStripMenuItem("Sair", null, delegate { Quit(); }));
        menu.Opening += delegate { RefreshMenu(); };

        tray = new NotifyIcon();
        tray.Icon = LoadIcon();
        tray.Text = "FBT Deck Mobile";
        tray.ContextMenuStrip = menu;
        tray.Visible = true;
        tray.DoubleClick += delegate { OpenConfig(); };
        tray.BalloonTipClicked += delegate { OpenConfig(); }; // o aviso de plugin baixado mostra os botões Instalar na própria página

        readyTimer = new System.Windows.Forms.Timer();
        readyTimer.Interval = 500;
        readyTimer.Tick += delegate { CheckReady(); };

        StartHost();
    }

    // ---------------- caminhos e configuração ----------------

    public static string DataDir()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "FBT Deck Mobile");
    }

    public static string ReadConfig(string dataDir)
    {
        try { return File.ReadAllText(Path.Combine(dataDir, "config.json"), Encoding.UTF8); }
        catch { return ""; }
    }

    static string JsonValue(string json, string key, string fallback)
    {
        Match m = Regex.Match(json, "\"" + key + "\"\\s*:\\s*(\"([^\"]*)\"|(\\d+))");
        if (!m.Success) return fallback;
        return m.Groups[2].Success && m.Groups[2].Length > 0 ? m.Groups[2].Value : m.Groups[3].Value;
    }

    static string Port(string json) { return JsonValue(json, "port", "3900"); }

    public static string ConfigUrl(string json) { return "http://127.0.0.1:" + Port(json) + "/config"; }

    static string LanIp()
    {
        string best = null;
        try
        {
            foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (ni.OperationalStatus != OperationalStatus.Up) continue;
                if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                IPInterfaceProperties props = ni.GetIPProperties();
                bool hasGateway = false;
                foreach (GatewayIPAddressInformation g in props.GatewayAddresses)
                    if (g.Address.AddressFamily == AddressFamily.InterNetwork && !g.Address.Equals(IPAddress.Any)) hasGateway = true;
                foreach (UnicastIPAddressInformation a in props.UnicastAddresses)
                {
                    if (a.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                    string ip = a.Address.ToString();
                    if (ip.StartsWith("169.254.") || ip.StartsWith("127.")) continue;
                    if (hasGateway) return ip; // interface com saída para a rede: a do Wi-Fi/cabo
                    if (best == null) best = ip;
                }
            }
        }
        catch { }
        return best;
    }

    // Endereço para o celular: sem ":porta" quando o FBT Deck conseguiu usar a porta 80.
    string PhoneUrl()
    {
        string ip = LanIp();
        if (ip == null) return null;
        string status = "";
        try { status = File.ReadAllText(Path.Combine(dataDir, "status.json"), Encoding.UTF8); } catch { }
        string port = JsonValue(status, "phonePort", Port(ReadConfig(dataDir)));
        return "http://" + ip + (port == "80" ? "" : ":" + port) + "/";
    }

    // ---------------- host (node.exe) ----------------

    void StartHost()
    {
        string node = Path.Combine(appDir, @"runtime\node.exe");
        string script = Path.Combine(appDir, @"host\host.js");
        if (!File.Exists(node) || !File.Exists(script))
        {
            MessageBox.Show("Arquivos do FBT Deck não encontrados. Reinstale o programa.", "FBT Deck Mobile", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Quit();
            return;
        }
        ProcessStartInfo psi = new ProcessStartInfo(node, "\"" + script + "\"");
        psi.WorkingDirectory = Path.Combine(appDir, "host");
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.StandardOutputEncoding = Encoding.UTF8;
        psi.StandardErrorEncoding = Encoding.UTF8;
        psi.EnvironmentVariables["FBTDECK_DATA"] = dataDir;

        lock (logLock) { try { File.WriteAllText(logFile, "", Encoding.UTF8); } catch { } lastLines.Clear(); }
        host = new Process();
        host.StartInfo = psi;
        host.EnableRaisingEvents = true;
        host.OutputDataReceived += OnOutput;
        host.ErrorDataReceived += OnOutput;
        host.Exited += OnHostExited;
        try
        {
            host.Start();
            host.BeginOutputReadLine();
            host.BeginErrorReadLine();
            readyTimer.Start();
        }
        catch (Exception e)
        {
            MessageBox.Show("Não foi possível iniciar o FBT Deck:\n" + e.Message, "FBT Deck Mobile", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    void OnOutput(object sender, DataReceivedEventArgs e)
    {
        if (e.Data == null) return;
        lock (logLock)
        {
            try { File.AppendAllText(logFile, e.Data + Environment.NewLine, Encoding.UTF8); } catch { }
            lastLines.Enqueue(e.Data);
            while (lastLines.Count > 5) lastLines.Dequeue();
        }
        // "hh:mm:ss Plugin baixado: Nome (arquivo)": avisa no canto da tela; o clique abre a configuração,
        // onde aparece o botão Instalar.
        int i = e.Data.IndexOf("Plugin baixado: ");
        if (i >= 0 && i <= 9)
        {
            string what = e.Data.Substring(i + 16);
            bool bad = what.Contains(" - ");
            ui.BeginInvoke((MethodInvoker)delegate
            {
                tray.ShowBalloonTip(10000, bad ? "Plugin baixado (não funciona no FBT Deck)" : "Plugin baixado",
                    what + (bad ? "" : "\nClique aqui para instalar no FBT Deck."), bad ? ToolTipIcon.Warning : ToolTipIcon.Info);
            });
        }
    }

    // Quando o host responde, avisa onde conectar o celular.
    void CheckReady()
    {
        string json = ReadConfig(dataDir);
        if (json.Length == 0) return;
        try
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + Port(json) + "/icon.svg");
            req.Timeout = 400;
            req.Proxy = null;
            using (req.GetResponse()) { }
        }
        catch { return; }
        readyTimer.Stop();
        string url = PhoneUrl();
        if (firstRun)
        {
            firstRun = false;
            OpenUrl(ConfigUrl(json) + "#qr"); // primeira vez: já mostra o QR code para conectar o celular
        }
        else if (!quiet)
        {
            tray.ShowBalloonTip(5000, "FBT Deck está rodando",
                (url != null ? "No celular: " + url + "\n" : "") + "PIN: " + JsonValue(json, "pin", "?"), ToolTipIcon.Info);
        }
        quiet = false;
    }

    void OnHostExited(object sender, EventArgs e)
    {
        if (quitting) return;
        string tail;
        lock (logLock) { tail = string.Join("\n", lastLines.ToArray()); }
        DateTime now = DateTime.Now;
        crashes.RemoveAll(delegate (DateTime t) { return (now - t).TotalSeconds > 60; });
        crashes.Add(now);
        bool giveUp = crashes.Count > 3 || tail.Contains("já está em uso");
        ui.BeginInvoke((MethodInvoker)delegate
        {
            readyTimer.Stop();
            if (giveUp)
            {
                tray.ShowBalloonTip(10000, "FBT Deck parou", tail.Length > 0 ? tail : "Veja o log no menu do ícone.", ToolTipIcon.Error);
            }
            else
            {
                StartHost(); // reinicia sozinho
            }
        });
    }

    void StopHost()
    {
        Process p = host;
        host = null;
        if (p == null) return;
        p.Exited -= OnHostExited; // saída pedida por nós: não é queda
        try
        {
            if (p.HasExited) return;
            // Pede para o host salvar e fechar os plugins; se não sair, encerra a árvore toda.
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + Port(ReadConfig(dataDir)) + "/api/shutdown");
                req.Method = "POST";
                req.ContentType = "application/json";
                req.Timeout = 1500;
                req.Proxy = null;
                byte[] body = Encoding.UTF8.GetBytes("{}");
                req.ContentLength = body.Length;
                using (Stream s = req.GetRequestStream()) s.Write(body, 0, body.Length);
                using (req.GetResponse()) { }
            }
            catch { }
            if (!p.WaitForExit(3000))
            {
                ProcessStartInfo k = new ProcessStartInfo("taskkill", "/PID " + p.Id + " /T /F");
                k.CreateNoWindow = true;
                k.UseShellExecute = false;
                Process.Start(k).WaitForExit(3000);
            }
        }
        catch { }
    }

    void Restart()
    {
        readyTimer.Stop();
        StopHost();
        crashes.Clear();
        quiet = false;
        StartHost();
    }

    void Quit()
    {
        quitting = true;
        readyTimer.Stop();
        StopHost();
        tray.Visible = false;
        ExitThread();
    }

    // ---------------- menu ----------------

    void RefreshMenu()
    {
        string json = ReadConfig(dataDir);
        string url = PhoneUrl();
        phoneItem.Text = url != null ? "No celular: " + url : "No celular: (sem rede)";
        pinItem.Text = "PIN: " + JsonValue(json, "pin", "...");
        autoItem.Checked = IsAutostart();
    }

    void OpenConfig() { OpenUrl(ConfigUrl(ReadConfig(dataDir))); }

    void CopyAddress()
    {
        string url = PhoneUrl();
        if (url == null) return;
        try { Clipboard.SetText(url); } catch { }
        tray.ShowBalloonTip(2000, "Endereço copiado", url, ToolTipIcon.Info);
    }

    void OpenPluginsFolder()
    {
        string dir = Path.Combine(dataDir, "plugins");
        Directory.CreateDirectory(dir);
        OpenUrl(dir);
    }

    static bool IsAutostart()
    {
        using (RegistryKey k = Registry.CurrentUser.OpenSubKey(RunKey))
            return k != null && k.GetValue(RunName) != null;
    }

    void ToggleAutostart()
    {
        using (RegistryKey k = Registry.CurrentUser.CreateSubKey(RunKey))
        {
            if (k.GetValue(RunName) != null) k.DeleteValue(RunName, false);
            else k.SetValue(RunName, "\"" + Application.ExecutablePath + "\" --minimizado");
        }
        autoItem.Checked = IsAutostart();
    }

    public static void OpenUrl(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); } catch { }
    }

    static Icon LoadIcon()
    {
        try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
        catch { return SystemIcons.Application; }
    }
}
