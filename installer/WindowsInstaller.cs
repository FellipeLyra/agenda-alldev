using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Management;


using System.Reflection;
using System.Security.Cryptography;

using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class WindowsInstaller
{
    private const string Product = "Agenda Alldev";
    private static readonly string App = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Agenda Alldev");

    [STAThread]
    private static void Main(string[] args)
    {
        try
        {
            if (args.Length == 2 && args[0] == "/unpack") { Extract(Path.GetFullPath(args[1])); return; }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var setup = new SetupForm()) Application.Run(setup);
        }
        catch (Exception error) { MessageBox.Show(error.Message, Product, MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }

    private static void Extract(string root)
    {
        Directory.CreateDirectory(root);
        string prefix = root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var installed = new List<KeyValuePair<string,string>>();
        using (var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("agenda.zip"))
        using (var archive = new ZipArchive(payload, ZipArchiveMode.Read))
        {
            try
            {
                foreach (var entry in archive.Entries)
                {
                    string path = Path.GetFullPath(Path.Combine(root, entry.FullName));
                    if (!path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("Caminho inválido no instalador.");
                    if (entry.Name.Length == 0) Directory.CreateDirectory(path);
                    else
                    {
                        Directory.CreateDirectory(Path.GetDirectoryName(path));
                        InstallFile(entry,path,installed);
                    }
                }
            }
            catch
            {
                for (int index = installed.Count-1; index >= 0; index--)
                {
                    var change = installed[index];
                    if (change.Value == null) File.Delete(change.Key);
                    else File.Replace(change.Value,change.Key,null);
                }
                throw;
            }
        }
        foreach (var change in installed)
            if (change.Value != null) File.Delete(change.Value);
    }

    private static void InstallFile(ZipArchiveEntry entry, string path, List<KeyValuePair<string,string>> installed)
    {
        if (File.Exists(path) && new FileInfo(path).Length == entry.Length)
        {
            using (var hash = SHA256.Create())
            using (var existing = File.Open(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite | FileShare.Delete))
            using (var incoming = entry.Open())
            {
                if (hash.ComputeHash(existing).SequenceEqual(hash.ComputeHash(incoming))) return;
            }
        }

        string temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            entry.ExtractToFile(temporary);
            string original = null;
            if (File.Exists(path))
            {
                original = temporary + ".previous";
                File.Replace(temporary,path,original);
            }
            else File.Move(temporary,path);
            installed.Add(new KeyValuePair<string,string>(path,original));
        }
        catch (IOException error)
        {
            throw new IOException("Não foi possível atualizar " + entry.Name +
                ". Se a Agenda estiver em execução, use Configurações → Servidor e backup → Encerrar servidor e tente novamente.",error);
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }

    private sealed class LocalControl
    {
        public LocalControl() { }
        public int pid { get; set; }
        public string token { get; set; }
    }

    private static bool StopInstalledServer(string root)
    {
        string runtime = Path.Combine(root,"runtime","node.exe");
        if (!File.Exists(runtime)) return false;
        string data = Environment.GetEnvironmentVariable("ALLDEV_DATA");
        if (String.IsNullOrWhiteSpace(data)) data = Path.Combine(root,"dados");
        data = Path.GetFullPath(Path.Combine(root,data));
        string metadata = Path.Combine(data,"server-control.json");
        LocalControl control = null;
        if (File.Exists(metadata))
        {
            try { control = new JavaScriptSerializer().Deserialize<LocalControl>(File.ReadAllText(metadata)); }
            catch (ArgumentException) { }
            catch (IOException) { }
            catch (InvalidOperationException) { }
        }
        bool backedUp = false;
        bool stopped = false;
        using (var search = new ManagementObjectSearcher("SELECT ProcessId, ExecutablePath, CommandLine FROM Win32_Process WHERE Name = 'node.exe'"))
        using (var found = search.Get())
        {
            foreach (ManagementObject item in found)
            using (item)
            {
                if (!String.Equals(item["ExecutablePath"] as string,runtime,StringComparison.OrdinalIgnoreCase)) continue;
                var argument = Regex.Match(item["CommandLine"] as string ?? "",@"^\s*(?:""[^""]+""|\S+)\s+(""[^""]+""|\S+)");
                if (!argument.Success) continue;
                string script = argument.Groups[1].Value.Trim('"');
                if (!String.Equals(script,"server.mjs",StringComparison.OrdinalIgnoreCase) &&
                    !String.Equals(script,Path.Combine(root,"server.mjs"),StringComparison.OrdinalIgnoreCase)) continue;
                Process running;
                try { running = Process.GetProcessById(Convert.ToInt32(item["ProcessId"])); }
                catch (ArgumentException) { continue; }
                using (running)
                {
                    if (running.HasExited) continue;
                    Guid token;
                    if (control != null && control.pid == running.Id && File.GetLastWriteTimeUtc(metadata) >= running.StartTime.ToUniversalTime() &&
                        Guid.TryParseExact(control.token,"D",out token))
                    {
                        File.WriteAllText(Path.Combine(data,"stop-"+token.ToString("D")+".request"),"");
                    }
                    else
                    {
                        if (!backedUp) { BackUpBeforeUpgrade(runtime,data); backedUp = true; }
                        if (!running.HasExited) running.Kill();
                    }
                    if (!running.WaitForExit(30000))
                        throw new IOException("A Agenda ainda está finalizando uma operação. Aguarde alguns instantes e tente novamente.");
                    stopped = true;
                }
            }
        }
        return stopped;
    }

    private static void BackUpBeforeUpgrade(string runtime,string data)
    {
        string database = Path.Combine(data,"agenda.sqlite");
        if (!File.Exists(database)) return;
        string folder = Path.Combine(data,"backups");
        Directory.CreateDirectory(folder);
        var start = new ProcessStartInfo(runtime,"--input-type=commonjs -e \"const s=require('node:sqlite'); const d=new s.DatabaseSync(process.env.AGENDA_INSTALL_DB,{readOnly:true}); s.backup(d,process.env.AGENDA_INSTALL_BACKUP).finally(()=>d.close()).catch(e=>{console.error(e.message);process.exitCode=1})\"")
        {
            UseShellExecute = false,
            CreateNoWindow = true
        };
        start.EnvironmentVariables["AGENDA_INSTALL_DB"] = database;
        start.EnvironmentVariables["AGENDA_INSTALL_BACKUP"] = Path.Combine(folder,"antes-da-atualizacao-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+"-"+Guid.NewGuid().ToString("N").Substring(0,6)+".sqlite");
        using (var backup = Process.Start(start))
        {
            if (!backup.WaitForExit(60000))
            {
                backup.Kill();
                throw new IOException("A cópia de segurança ainda não terminou. A Agenda continua aberta.");
            }
            if (backup.ExitCode != 0) throw new IOException("Não foi possível copiar o banco. A Agenda continua aberta.");
        }
    }

    private static void Shortcut(string path, string target, string arguments)
    {
        Type shellType = Type.GetTypeFromProgID("WScript.Shell");
        dynamic shell = Activator.CreateInstance(shellType);
        dynamic link = shell.CreateShortcut(path);
        link.TargetPath = target;
        link.Arguments = arguments;
        link.WorkingDirectory = App;
        link.Description = Product;
        link.Save();
    }

    private sealed class SetupForm : Form
    {
        private readonly RadioButton server;
        private readonly RadioButton client;
        private readonly TextBox url;
        private readonly CheckBox startup;
        private readonly CheckBox share;
        private readonly Button install;
        private readonly Label status;

        internal SetupForm()
        {
            Text = "Instalação da Agenda Alldev";
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            ClientSize = new Size(525, 365);
            Font = new Font("Segoe UI", 10);
            BackColor = Color.White;
            var title = new Label { Text = Product, Font = new Font("Segoe UI", 22, FontStyle.Bold),
                ForeColor = Color.FromArgb(11,31,75), AutoSize = true, Location = new Point(23,17) };
            var intro = new Label { Text = "Como deseja usar a Agenda neste computador?", AutoSize = true, Location = new Point(27,59) };
            server = new RadioButton { Text = "Configurar este computador como servidor", AutoSize = true, Location = new Point(28,95), Checked = true };
            client = new RadioButton { Text = "Conectar a um servidor existente", AutoSize = true, Location = new Point(28,128) };
            url = new TextBox { Location = new Point(49,157), Width = 365, Enabled = false, AccessibleName = "Código ou endereço HTTPS do servidor" };
            var test = new Button { Text = "Testar", Location = new Point(423,156), Width = 65, Enabled = false };
            string startupLink = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup),Product+" - Servidor.lnk");
            startup = new CheckBox { Text = "Iniciar servidor ao entrar no Windows", AutoSize = true, Location = new Point(28,194), Checked = File.Exists(startupLink) };
            share = new CheckBox { Text = "Configurar a rede cabeada agora", AutoSize = true, Location = new Point(28,222) };
            var help = new Label { AutoSize = false, Size = new Size(470,38), Location = new Point(28,252),
                Text = "Marque a opção de rede para exibir o código de conexão do servidor. A primeira conta é criada no navegador." };
            status = new Label { AutoSize = false, Size = new Size(345,46), Location = new Point(28,303), ForeColor = Color.FromArgb(61,75,103) };
            install = new Button { Text = "Instalar", Location = new Point(385,301), Width = 105, Height = 34,
                FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(0,102,255), ForeColor = Color.White };
            server.CheckedChanged += delegate {
                url.Enabled = client.Checked;
                test.Enabled = client.Checked;
                startup.Visible = share.Visible = server.Checked;
                install.Text = server.Checked ? "Instalar" : "Conectar";
                help.Text = server.Checked ? "Marque a opção de rede para exibir o código de conexão do servidor. A primeira conta é criada no navegador." :
                    "Digite o código fixo do servidor ou informe um endereço HTTPS.";
            };
            test.Click += async delegate {
                test.Enabled = false;
                try
                {
                    string input = url.Text;
                    status.Text = "Procurando a Agenda na rede…";
                    await System.Threading.Tasks.Task.Run(() => AgendaConnection.Find(input).Check());
                    status.Text = "Servidor Agenda Alldev encontrado.";
                }
                catch (Exception error) { status.Text = error.Message; }
                finally { test.Enabled = client.Checked; }
            };
            install.Click += Install;
            AcceptButton = install;
            Controls.AddRange(new Control[] { title,intro,server,client,url,test,startup,share,help,status,install });
        }

        private async void Install(object sender, EventArgs args)
        {
            install.Enabled = false;
            url.Enabled = false;
            status.Text = "Instalando…";
            try
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                string link = Product + (server.Checked ? " - Servidor" : "") + ".lnk";
                if (server.Checked)
                {
                    if (!Environment.Is64BitOperatingSystem)
                        throw new InvalidOperationException("O runtime incluído requer Windows de 64 bits.");
                    string shell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
                    string cmd = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + Path.Combine(App, "Start-Agenda.ps1") + "\"";
                    await System.Threading.Tasks.Task.Run(() =>
                    {
                        bool wasRunning = StopInstalledServer(App);
                        try { Extract(App); }
                        catch
                        {
                            if (wasRunning) Process.Start(new ProcessStartInfo(shell,cmd+" -SemNavegador") { WindowStyle = ProcessWindowStyle.Hidden });
                            throw;
                        }
                    });
                    Shortcut(Path.Combine(desktop,link),shell,cmd);
                    Shortcut(Path.Combine(programs,link),shell,cmd);
                    string network = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + Path.Combine(App, "installer", "Compartilhar-Agenda.ps1") + "\"";
                    string networkLink = Product + " - Compartilhar na rede.lnk";
                    Shortcut(Path.Combine(desktop,networkLink),shell,network);
                    Shortcut(Path.Combine(programs,networkLink),shell,network);
                    string autostart = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup),link);
                    if (startup.Checked) Shortcut(autostart,shell,cmd+" -SemNavegador");
                    else if (File.Exists(autostart)) File.Delete(autostart);
                    Process.Start(new ProcessStartInfo(shell,share.Checked ? network : cmd) { WindowStyle = ProcessWindowStyle.Hidden });
                }
                else
                {
                    string input = url.Text;
                    status.Text = "Procurando a Agenda na rede…";
                    var connection = await System.Threading.Tasks.Task.Run(() => AgendaConnection.Find(input));
                    var certificate = await System.Threading.Tasks.Task.Run(() => connection.Check());
                    string address = connection.Address;
                    if (certificate != null)
                    {
                        if (MessageBox.Show(this,"Conectar à Agenda em " + address + " usando o código recebido?",Product,
                            MessageBoxButtons.OKCancel,MessageBoxIcon.Question) != DialogResult.OK) return;
                        AgendaConnection.TrustCertificate(certificate);
                        await System.Threading.Tasks.Task.Run(() => connection.Check(false));
                    }
                    string contents = "[InternetShortcut]\r\nURL="+address+"\r\n";
                    File.WriteAllText(Path.Combine(desktop,Product+".url"), contents);
                    File.WriteAllText(Path.Combine(programs,Product+".url"), contents);
                    Process.Start(new ProcessStartInfo(address) { UseShellExecute = true });
                }
                MessageBox.Show("Instalação concluída. Abra a Agenda Alldev pelo atalho criado.",Product,
                    MessageBoxButtons.OK,MessageBoxIcon.Information);
                Close();
            }
            catch (Exception error)
            {
                status.Text = "Não foi possível concluir. Confira a mensagem e tente novamente.";
                MessageBox.Show(this,error.Message,Product,MessageBoxButtons.OK,MessageBoxIcon.Warning);
            }
            finally {
                if (!IsDisposed)
                {
                    install.Enabled = true;
                    url.Enabled = client.Checked;
                }
            }
        }
    }
}
