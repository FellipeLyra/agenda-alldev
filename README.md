# Agenda Alldev

Agenda interna em português para atendimentos, reuniões, compromissos e continuidade de trabalho. Um único computador executa o servidor e o SQLite. Os colaboradores usam um navegador conectado ao servidor pela rede local. A instalação, o uso e os backups podem ser feitos sem internet.

## Downloads e documentação

| Recurso | Link |
| --- | --- |
| Instalador para Windows x64 | [Baixar Agenda-Alldev-Instalador-x64.exe](https://github.com/FellipeLyra/agenda-alldev/releases/download/v1.5.7/Agenda-Alldev-Instalador-x64.exe) |
| Manual de uso | [Abrir o manual](MANUAL.md) |
| Instalação no Windows | [Ver instruções](#instalar-no-windows) |
| Rede cabeada em poucos cliques | [Configurar HTTPS e acesso da equipe](#habilitar-acesso-pela-rede-local) |
| Backup e recuperação | [Configurar backup e restaurar dados](#backup-e-recuperação) |
| Código-fonte | [Baixar ZIP da versão 1.5.7](https://github.com/FellipeLyra/agenda-alldev/archive/refs/tags/v1.5.7.zip) |
| Versão 1.5.7 | [Ver a versão no GitHub](https://github.com/FellipeLyra/agenda-alldev/releases/tag/v1.5.7) |

## Capturas de tela

As imagens mostram a Agenda Alldev em uma instalação de demonstração com dados fictícios.

### Agenda do dia

Veja os compromissos na linha do tempo, com o próximo atendimento e as pendências no painel lateral.

![Agenda do dia com compromissos por horário, resumo e pendências](docs/imagens/agenda-do-dia.png)

### Kanban

Organize os agendamentos em colunas por status. Os cartões usam as cores das categorias da Agenda.

![Kanban com agendamentos em colunas por status e cartões coloridos por categoria](docs/imagens/kanban.png)

### Agenda da equipe

Compare sua agenda com a de um colaborador ou escolha **Toda a equipe** para encontrar um horário em comum.

![Agenda da equipe com os horários de dois colaboradores lado a lado](docs/imagens/agenda-da-equipe.png)

### Transferência de atendimento

Confira o que já foi feito, o próximo passo e o horário sugerido antes de responder.

![Transferência recebida com contexto do atendimento e opções de resposta](docs/imagens/transferencia.png)

## Instalar no Windows

1. Abra **Agenda-Alldev-Instalador-x64.exe** em um computador Windows x64. O instalador usa Windows Forms e inclui o runtime Node.js para o servidor. O executável não tem assinatura digital.
2. Escolha **Configurar este computador como servidor**. A opção de iniciar com o Windows cria um atalho que executa o servidor ao entrar na conta que instalou a Agenda.
3. Quando o navegador abrir em http://127.0.0.1:41777, cadastre o primeiro administrador e entre.
4. Os colegas podem selecionar **Criar conta** na tela inicial. Em **Configurações → Colaboradores**, aprove as solicitações ou adicione contas diretamente. A primeira execução começa com uma agenda vazia.
5. Para acessar por outros computadores, configure HTTPS conforme a seção seguinte. Nos clientes, abra o endereço fornecido pelo administrador ou use o modo **Conectar a um servidor existente** do instalador para criar um atalho.

A instalação por usuário fica em **%LOCALAPPDATA%\Agenda Alldev**. O subdiretório **dados** contém o SQLite. **servidor.log** e **servidor-erros.log** ficam na pasta da aplicação. Para instalar uma atualização, execute o novo instalador no modo servidor. Ele encerra a instância instalada, substitui os arquivos do programa e inicia a nova versão. O diretório **dados** é preservado. Ao atualizar uma versão antiga, o instalador faz uma cópia do banco antes de encerrar o processo. A equipe fica offline durante a reinstalação. Para remover atalhos e arquivos, encerre o servidor, preserve um backup dos dados e remova a pasta e os atalhos criados.

### Habilitar acesso pela rede local

#### Usar o código do servidor na rede cabeada

1. **No servidor**, marque **Configurar a rede cabeada agora** ao instalar. Se a Agenda já estiver instalada, abra **Agenda Alldev - Compartilhar na rede** na Área de Trabalho. O assistente reinicia o servidor quando a rede precisa ser habilitada.
2. Confirme a Ethernet indicada e aprove as permissões do Windows. Se a rede já funcionava antes da versão 1.2.0, abra o atalho uma vez para liberar a descoberta no Firewall do Windows. Copie o código que o assistente mostra e envie-o ao colega. O código também aparece em **Código do servidor** para o administrador no computador servidor.
3. **No outro PC da mesma rede**, execute o instalador, selecione **Conectar a um servidor existente**, cole ou digite o código e clique em **Conectar**. Após a confirmação no Windows, o navegador abre a Agenda. Entre com a conta de colaborador e use o atalho nas próximas visitas.

O código pertence à instalação do servidor e permanece o mesmo ao fechar, reiniciar ou atualizar a Agenda. Ele é preservado no banco de dados e nos backups. Use a conta de colaborador para entrar na Agenda.

O assistente usa HTTPS na porta TCP 41777 e descoberta local na porta UDP 41778. A descoberta funciona no mesmo segmento de rede e não usa a internet. Reserve o IP do servidor no roteador ou DHCP para conservar a configuração de rede. Em redes onde a descoberta estiver bloqueada, use o endereço HTTPS e configure a confiança do certificado no cliente.

#### Configuração manual

O servidor só aceita conexões externas ao próprio computador com TLS configurado. Defina um nome de host resolvível na rede ou um endereço reservado no DHCP para que o endereço permaneça estável. Na configuração manual, informe aos colegas o nome de host ou o IP e a porta do servidor.

1. No computador servidor, entre como administrador e use **Configurações → Servidor e backup → Encerrar servidor**. A opção aparece ao abrir a Agenda pelo endereço local do computador, como **http://127.0.0.1:41777**. Em uma execução feita com **npm start**, também é possível usar Ctrl+C no terminal.
2. Se sua empresa já tem uma autoridade certificadora interna, solicite um certificado de servidor com o nome de rede e o SAN correspondente ao endereço usado pelos clientes. Inclua **localhost** no SAN se for usar o atalho padrão do computador servidor. Coloque os arquivos PEM no diretório **dados** e crie **servidor.json** nesse mesmo diretório. Também há suporte a PFX.

    ~~~json
    {
      "host": "0.0.0.0",
      "port": 41777,
      "timezone": "America/Sao_Paulo",
      "cert": "certificado.pem",
      "key": "chave.pem"
    }
    ~~~

    Para uma instalação pequena com certificado dedicado, o script abaixo gera um PFX, a configuração e um certificado público. Execute no servidor, na pasta da instalação, ajustando os valores à sua rede.

    ~~~powershell
    powershell -ExecutionPolicy Bypass -File .\installer\Configurar-Rede.ps1 -NomeServidor "agenda.empresa.local" -EnderecoIP "192.168.1.20"
    ~~~

3. Em cada computador, inclusive no servidor, confira a impressão digital e confie no certificado público gerado exclusivamente para esse servidor, ou use a autoridade interna já confiável. Distribua apenas **agenda-publico.cer**. Os arquivos **agenda-servidor.pfx**, **agenda-servidor.senha** ou a chave PEM ficam restritos à conta do servidor.
4. Autorize a porta TCP escolhida no Firewall do Windows somente no perfil de rede privada ou de domínio e no intervalo interno autorizado. Inicie o servidor pelo atalho. Abra **https://agenda.empresa.local:41777** em um cliente. O nome ou IP precisa coincidir com o certificado.
5. Verifique **Conectado · Rede local** na barra lateral. Em **Configurações**, o endereço corrente e o painel de sincronização permitem verificar a conexão.

Para TLS por PFX, use as chaves **pfx** e **pfxPasswordFile** em vez de **cert** e **key**. Ambos os caminhos são relativos a **dados** ou absolutos. O arquivo de senha do PFX deve conter apenas a senha. Se o certificado for substituído, reinicie o servidor e atualize a confiança dos clientes conforme o procedimento da empresa.

### Offline

Sem internet, a Agenda segue usando a rede local normalmente. Quando o próprio servidor fica indisponível, o navegador pode reabrir o aplicativo pelo cache e permite criar compromissos próprios, editar dados permitidos e adicionar observações à fila local. Para isso, abra e use o aplicativo ao menos uma vez em um navegador compatível usando localhost ou HTTPS confiável. Mantenha o mesmo endereço, navegador e perfil nas próximas visitas. Evite usar modo anônimo ou perfis compartilhados. O cache guarda dados acessíveis da sessão naquele perfil e é limpo ao sair com o servidor disponível.

Quando o servidor volta, as operações sincronizam na ordem local, com identificadores idempotentes. Alterações concorrentes exigem revisão pelo botão de conexão no rodapé. Solicitações compartilhadas, anexos, recorrências e ações administrativas exigem servidor disponível.

### Backup e recuperação

- Em **Configurações → Servidor e backup**, escolha o destino e a retenção. Sem ajuste, o servidor grava em **dados\backups** e mantém 30 dias. A verificação automática diária ocorre enquanto o servidor está em execução. Para antecipar, clique em **Criar backup**.
- Cada cópia SQLite inclui anexos, usuários, histórico, categorias e configurações registradas no aplicativo. Conserve separadamente **servidor.json** e o material TLS em armazenamento com acesso restrito para recuperar a configuração de rede. O destino pode ser um disco externo ou caminho de rede gravável pela conta que executa o servidor.
- Para restaurar, encerre o servidor, abra PowerShell na pasta da instalação e execute o comando abaixo com o caminho real do backup. O restaurador verifica a integridade, conserva uma cópia do banco anterior e invalida as sessões restauradas. Após reiniciar, entre novamente.

    ~~~powershell
    .\runtime\node.exe .\maintenance.mjs restore "D:\Backups\agenda-exemplo.sqlite" --servidor-parado
    ~~~

- Em **Conta e dados**, exporte os compromissos em CSV ou ICS. Esses formatos servem para consultar ou importar compromissos em outros calendários. A recuperação completa usa o backup SQLite.

## Executar pelo código-fonte

Use Node.js 26 ou superior, sem instalar bibliotecas npm. Na pasta do projeto:

~~~powershell
npm start
npm test
npm run test:browser
~~~

O teste de navegador usa Playwright e um navegador Chromium, como Edge ou Chrome. Instale Playwright no ambiente de teste ou informe o caminho do pacote existente com **ALLDEV_PLAYWRIGHT**. Se necessário, indique o executável do navegador em **ALLDEV_CHROME**. O servidor e os testes de integração não precisam do Playwright. Os testes trabalham com dados temporários e portas distintas. Para trocar o local de dados e a porta no servidor, use **ALLDEV_DATA** e **ALLDEV_PORT** ou edite **servidor.json**. Para produção na rede, a configuração persistente de HTTPS é necessária.

- **server.mjs** serve a interface e a API REST, autentica com Argon2id e emite eventos de atualização por SSE.
- **schema.sql** contém o esquema inicial. O servidor executa as migrações ao iniciar. SQLite mantém dados, anexos e histórico no computador servidor.
- **public** contém a interface web instalável e o cache local. O navegador pode oferecer sua própria opção de instalação do aplicativo.
- **maintenance.mjs** restaura uma cópia SQLite validada com o servidor parado.
- **installer** contém os scripts do Windows e o código-fonte do instalador.
- **test** contém os testes de integração e o fluxo de navegador.

Para reconstruir o instalador, use **installer\Build-Windows.ps1** com um diretório de build novo, o caminho do executável de saída e o arquivo LICENSE da distribuição do Node.js que será incluída. Para o runtime deste pacote, consulte a [licença do Node.js 26.13.0](https://github.com/nodejs/node/blob/v26.13.0/LICENSE). Selecione o runtime x64 correspondente. A aplicação usa APIs nativas do navegador e do Node.js, com SSE para atualizações e navegador/PWA como cliente desktop.

## Validação na rede da empresa

Os testes de sessão, transferência, atribuição, convite, conflitos, permissões, persistência e recuperação podem ser reproduzidos em um só computador. A verificação de implantação envolve dois computadores reais.

1. Abra o endereço HTTPS com certificado confiável em dois computadores da mesma LAN. Entre com contas diferentes e confira que as agendas pessoais exibem seus próprios itens.
2. Envie um atendimento com contexto de A para B. Antes do aceite, veja que ele permanece com A. Após o aceite, confira a mudança nos dois computadores e depois conclua o atendimento em B. A deve receber a notificação.
3. Desconecte um cliente da LAN, mantenha seu navegador disponível e salve um compromisso próprio. Confira a fila e reconecte. Valide que ele aparece uma vez. Repita com edição concorrente e confira o aviso de revisão.
4. Teste sem acesso à internet e com a LAN conectada. Valide novamente o acesso e as notificações. Faça um backup e restaure primeiro em uma instalação de teste.
