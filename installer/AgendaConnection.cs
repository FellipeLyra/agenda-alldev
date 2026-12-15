using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal sealed class AgendaConnection
{
    private const int DiscoveryPort = 41778;
    private const string Protocol = "agenda-alldev-discovery-v1";
    internal string Address { get; private set; }
    private byte[] Fingerprint { get; set; }

    internal static AgendaConnection Find(string input)
    {
        Uri address;
        if (Uri.TryCreate(input.Trim(),UriKind.Absolute,out address) && address.Scheme == "https" &&
            address.Host.Length > 0 && address.UserInfo.Length == 0 && address.AbsolutePath == "/" &&
            address.Query.Length == 0 && address.Fragment.Length == 0)
            return new AgendaConnection { Address = address.GetLeftPart(UriPartial.Authority) };

        string code = Regex.Replace(input,@"[\s-]","");
        if (!Regex.IsMatch(code,@"\A[0-9]{20}\z"))
            throw new InvalidOperationException("Digite o código de 20 números ou o endereço HTTPS da Agenda.");
        return Discover(code);
    }

    private static AgendaConnection Discover(string code)
    {
        byte[] challenge = new byte[16];
        using (var random = RandomNumberGenerator.Create()) random.GetBytes(challenge);
        string nonce = Convert.ToBase64String(challenge);
        var serializer = new JavaScriptSerializer { MaxJsonLength = 1800 };
        byte[] query = Encoding.UTF8.GetBytes(serializer.Serialize(new { v=1,code=code,nonce=nonce }));
        var broadcasts = GetBroadcasts().Distinct().ToArray();
        if (broadcasts.Length == 0) throw new IOException("Conecte este computador à mesma rede local da Agenda.");
        using (var udp = new UdpClient(new IPEndPoint(IPAddress.Any,0)))
        {
            udp.EnableBroadcast = true;
            for (int attempt = 0; attempt < 3; attempt++)
            {
                foreach (var broadcast in broadcasts)
                {
                    try { udp.Send(query,query.Length,new IPEndPoint(broadcast,DiscoveryPort)); }
                    catch (SocketException) { }
                }
                var wait = Stopwatch.StartNew();
                while (wait.ElapsedMilliseconds < 1200)
                {
                    udp.Client.ReceiveTimeout = Math.Max(1,1200-(int)wait.ElapsedMilliseconds);
                    var source = new IPEndPoint(IPAddress.Any,0);
                    try
                    {
                        byte[] packet = udp.Receive(ref source);
                        var connection = ReadReply(packet,source,code,nonce);
                        if (connection != null) return connection;
                    }
                    catch (SocketException error)
                    {
                        if (error.SocketErrorCode != SocketError.TimedOut && error.SocketErrorCode != SocketError.ConnectionReset) throw;
                    }
                }
            }
        }
        throw new IOException("Servidor não encontrado. Confira o código e se os dois computadores estão na mesma rede cabeada.");
    }

    private static IEnumerable<IPAddress> GetBroadcasts()
    {
        foreach (var adapter in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (adapter.OperationalStatus != OperationalStatus.Up) continue;
            foreach (var member in adapter.GetIPProperties().UnicastAddresses)
            {
                if (!IsPrivateIPv4(member.Address) || member.IPv4Mask == null) continue;
                byte[] address = member.Address.GetAddressBytes(), mask = member.IPv4Mask.GetAddressBytes();
                for (int i = 0; i < address.Length; i++) address[i] |= (byte)~mask[i];
                yield return new IPAddress(address);
            }
        }
    }

    private static AgendaConnection ReadReply(byte[] packet,IPEndPoint source,string code,string nonce)
    {
        if (packet.Length > 1800 || source.Port != DiscoveryPort || !IsPrivateIPv4(source.Address)) return null;
        try
        {
            var serializer = new JavaScriptSerializer { MaxJsonLength = 1800,RecursionLimit = 3 };
            var reply = serializer.Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(packet));
            object v,url,nonceField,keyField,fingerprintField,signatureField;
            IPAddress ip;
            Uri address;
            if (reply == null || !reply.TryGetValue("v",out v) || !Equals(v,1) ||
                !reply.TryGetValue("nonce",out nonceField) || !Equals(nonceField,nonce) ||
                !reply.TryGetValue("url",out url) || !Uri.TryCreate(url as string,UriKind.Absolute,out address) ||
                address.Scheme != "https" || address.AbsolutePath != "/" || address.UserInfo.Length > 0 ||
                address.Query.Length > 0 || address.Fragment.Length > 0 ||
                !IPAddress.TryParse(address.Host,out ip) || !ip.Equals(source.Address) ||
                !reply.TryGetValue("key",out keyField) ||
                !reply.TryGetValue("fingerprint",out fingerprintField) ||
                !reply.TryGetValue("signature",out signatureField)) return null;

            byte[] key = Convert.FromBase64String(keyField as string ?? "");
            byte[] fingerprint = Convert.FromBase64String(fingerprintField as string ?? "");
            byte[] signature = Convert.FromBase64String(signatureField as string ?? "");
            if (key.Length != 64 || signature.Length != 64 || fingerprint.Length != 32) return null;
            using (var hash = SHA256.Create())
            {
                byte[] bytes = hash.ComputeHash(key);
                ulong value = 0;
                for (int i = 0; i < 8; i++) value = (value << 8) | bytes[i];
                if (value.ToString("D20",CultureInfo.InvariantCulture) != code) return null;
            }
            byte[] blob = new byte[72];
            Encoding.ASCII.GetBytes("ECS1").CopyTo(blob,0);
            blob[4] = 32;
            key.CopyTo(blob,8);
            byte[] payload = Encoding.UTF8.GetBytes(String.Join("\n",Protocol,code,nonce,(string)url,(string)fingerprintField));
            using (var imported = CngKey.Import(blob,CngKeyBlobFormat.EccPublicBlob))
            using (var verifier = new ECDsaCng(imported))
            {
                verifier.HashAlgorithm = CngAlgorithm.Sha256;
                if (!verifier.VerifyData(payload,signature)) return null;
            }
            return new AgendaConnection { Address = address.GetLeftPart(UriPartial.Authority),Fingerprint = fingerprint };
        }
        catch (ArgumentException) { return null; }
        catch (FormatException) { return null; }
        catch (InvalidOperationException) { return null; }
        catch (CryptographicException) { return null; }
    }

    private static bool IsPrivateIPv4(IPAddress address)
    {
        byte[] ip = address.GetAddressBytes();
        return ip.Length == 4 && (ip[0] == 10 ||
            (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31) || (ip[0] == 192 && ip[1] == 168));
    }

    internal byte[] Check(bool useDiscoveredCertificate = true)
    {
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        var request = (HttpWebRequest)WebRequest.Create(Address + "/api/health");
        request.Timeout = 6000;
        request.ReadWriteTimeout = 6000;
        request.KeepAlive = false;
        request.AllowAutoRedirect = false;
        request.Proxy = null;
        byte[] verified = null;
        if (useDiscoveredCertificate && Fingerprint != null)
        {
            request.ServerCertificateValidationCallback = (_,presented,chain,errors) =>
            {
                if (presented == null || (errors & ~SslPolicyErrors.RemoteCertificateChainErrors) != SslPolicyErrors.None)
                    return false;
                byte[] raw = presented.GetRawCertData();
                using (var hash = SHA256.Create())
                    if (!hash.ComputeHash(raw).SequenceEqual(Fingerprint)) return false;
                verified = raw;
                return true;
            };
        }
        using (var response = (HttpWebResponse)request.GetResponse())
        using (var reader = new StreamReader(response.GetResponseStream()))
        {
            char[] buffer = new char[400];
            int length = reader.ReadBlock(buffer,0,buffer.Length);
            if (response.StatusCode != HttpStatusCode.OK || !new string(buffer,0,length).Contains("\"product\":\"Agenda Alldev\""))
                throw new InvalidOperationException("O endereço não identificou um servidor Agenda Alldev.");
        }
        if (useDiscoveredCertificate && Fingerprint != null && verified == null)
            throw new IOException("Não foi possível confirmar o certificado do servidor.");
        return verified;
    }

    internal static void TrustCertificate(byte[] raw)
    {
        using (var certificate = new X509Certificate2(raw))
        {
            var constraints = certificate.Extensions.OfType<X509BasicConstraintsExtension>().FirstOrDefault();
            var usages = certificate.Extensions.OfType<X509EnhancedKeyUsageExtension>().FirstOrDefault();
            if (constraints == null || constraints.CertificateAuthority || certificate.HasPrivateKey ||
                certificate.NotBefore > DateTime.Now || certificate.NotAfter < DateTime.Now ||
                !certificate.SubjectName.RawData.SequenceEqual(certificate.IssuerName.RawData) ||
                usages == null || !usages.EnhancedKeyUsages.Cast<Oid>().Any(usage => usage.Value == "1.3.6.1.5.5.7.3.1"))
                throw new InvalidDataException("O certificado desse servidor é inválido ou está vencido.");
            using (var store = new X509Store(StoreName.Root,StoreLocation.CurrentUser))
            {
                store.Open(OpenFlags.ReadWrite);
                if (store.Certificates.Find(X509FindType.FindByThumbprint,certificate.Thumbprint,false).Count == 0)
                    store.Add(certificate);
            }
        }
    }
}
