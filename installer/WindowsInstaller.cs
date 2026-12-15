using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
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
        using (var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("agenda.zip"))
        using (var archive = new ZipArchive(payload, ZipArchiveMode.Read))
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
                    entry.ExtractToFile(path, true);
                }
            }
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
        private readonly Button install;
        private readonly Label status;

        internal SetupForm()
        {
            Text = "Instalação da Agenda Alldev";
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            ClientSize = new Size(525, 344);
            Font = new Font("Segoe UI", 10);
            BackColor = Color.White;
            var title = new Label { Text = Product, Font = new Font("Segoe UI", 22, FontStyle.Bold),
                ForeColor = Color.FromArgb(11,31,75), AutoSize = true, Location = new Point(23,17) };
            var intro = new Label { Text = "Como deseja usar a Agenda neste computador?", AutoSize = true, Location = new Point(27,59) };
            server = new RadioButton { Text = "Configurar este computador como servidor", AutoSize = true, Location = new Point(28,95), Checked = true };
            client = new RadioButton { Text = "Conectar a um servidor existente", AutoSize = true, Location = new Point(28,128) };
            url = new TextBox { Location = new Point(49,157), Width = 365, Enabled = false, AccessibleName = "Endereço do servidor" };
            url.Text = "https://";
            var test = new Button { Text = "Testar", Location = new Point(423,156), Width = 65, Enabled = false };
            startup = new CheckBox { Text = "Iniciar servidor ao entrar no Windows", AutoSize = true, Location = new Point(28,194) };
            var help = new Label { AutoSize = false, Size = new Size(470,38), Location = new Point(28,223),
                Text = "A primeira conta é criada no navegador. Para habilitar a rede, consulte o guia de instalação." };
            status = new Label { AutoSize = false, Size = new Size(365,45), Location = new Point(28,281), ForeColor = Color.FromArgb(61,75,103) };
            install = new Button { Text = "Instalar", Location = new Point(385,279), Width = 105, Height = 34,
                FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(0,102,255), ForeColor = Color.White };
            server.CheckedChanged += delegate {
                url.Enabled = client.Checked;
                test.Enabled = client.Checked;
                startup.Enabled = server.Checked;
                help.Text = server.Checked ? "A primeira conta é criada no navegador. Para habilitar a rede, consulte o guia de instalação." :
                    "Use o endereço HTTPS fornecido pelo administrador. Testar verifica a conexão e o certificado.";
            };
            test.Click += async delegate {
                test.Enabled = false;
                try
                {
                    string address = ClientUrl();
                    status.Text = "Verificando servidor…";
                    await System.Threading.Tasks.Task.Run(() => CheckServer(address));
                    status.Text = "Servidor Agenda Alldev encontrado.";
                }
                catch (Exception error) { status.Text = error.Message; }
                finally { test.Enabled = client.Checked; }
            };
            install.Click += Install;
            AcceptButton = install;
            Controls.AddRange(new Control[] { title,intro,server,client,url,test,startup,help,status,install });
        }

        private string ClientUrl()
        {
            Uri address;
            if (!Uri.TryCreate(url.Text.Trim(), UriKind.Absolute, out address) || address.Scheme != "https" ||
                address.Host.Length == 0 || address.UserInfo.Length != 0)
                throw new InvalidOperationException("Informe o endereço HTTPS do servidor local.");
            return address.GetLeftPart(UriPartial.Authority);
        }

        private static void CheckServer(string address)
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            var request = (HttpWebRequest)WebRequest.Create(address + "/api/health");
            request.Timeout = 6000;
            request.ReadWriteTimeout = 6000;
            request.AllowAutoRedirect = false;
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream()))
            {
                char[] buffer = new char[256];
                int length = reader.ReadBlock(buffer,0,buffer.Length);
                if (response.StatusCode != HttpStatusCode.OK || !new string(buffer,0,length).Contains("\"product\":\"Agenda Alldev\""))
                    throw new InvalidOperationException("O endereço não identificou um servidor Agenda Alldev.");
            }
        }

        private async void Install(object sender, EventArgs args)
        {
            install.Enabled = false;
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
                    await System.Threading.Tasks.Task.Run(() => Extract(App));
                    string shell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
                    string cmd = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + Path.Combine(App, "Start-Agenda.ps1") + "\"";
                    Shortcut(Path.Combine(desktop,link),shell,cmd);
                    Shortcut(Path.Combine(programs,link),shell,cmd);
                    string autostart = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup),link);
                    if (startup.Checked) Shortcut(autostart,shell,cmd+" -SemNavegador");
                    else if (File.Exists(autostart)) File.Delete(autostart);
                    Process.Start(new ProcessStartInfo(shell,cmd) { WindowStyle = ProcessWindowStyle.Hidden });
                }
                else
                {
                    string address = ClientUrl();
                    string contents = "[InternetShortcut]\r\nURL="+address+"\r\n";
                    File.WriteAllText(Path.Combine(desktop,Product+".url"), contents);
                    File.WriteAllText(Path.Combine(programs,Product+".url"), contents);
                    Process.Start(new ProcessStartInfo(address) { UseShellExecute = true });
                }
                MessageBox.Show("Instalação concluída. Abra a Agenda Alldev pelo atalho criado.",Product,
                    MessageBoxButtons.OK,MessageBoxIcon.Information);
                Close();
            }
            catch (Exception error) { status.Text = error.Message; install.Enabled = true; }
        }
    }
}
