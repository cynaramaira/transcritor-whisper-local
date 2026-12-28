# Transcritor Whisper Local

Interface web minimalista para transcrever áudios e vídeos **100% offline** usando `whisper.cpp` e `FFmpeg`, sem dependências npm externas.

O código desta interface foi desenvolvido com auxílio de inteligência artificial.

## O que você consegue fazer

- Enviar arquivos de áudio ou vídeo por arrastar e soltar (`.mp3`, `.wav`, `.m4a`, `.mp4`, `.mkv`, `.mov`, `.ogg`, entre outros).
- Informar nomes próprios ou o assunto da gravação para melhorar a precisão do reconhecimento.
- Acompanhar o progresso da transcrição em tempo real, com fallback automático entre **GPU CUDA**, **GPU Vulkan** e **CPU**.
- Ler o resultado frase a frase na aba **Interativo**:
  - passe o mouse sobre uma frase para ver a minutagem acima dela;
  - clique na frase para abrir o botão **Escutar** e ouvir a partir daquele instante;
  - ative o modo **Tela cheia** para revisar com mais conforto.
- Copiar ou baixar o resultado em **Texto** (`.txt`) e **SRT** (`.srt`).
- Manter um **dicionário fonético editável** (`dicionario.txt`) com termos canônicos ou substituições diretas (`errado = certo`) e clicar em **Reaplicar dicionário** para corrigir o texto na hora sem transcrever novamente.
- Consultar o guia rápido dentro da própria interface clicando no botão **Como usar** no topo ou passando o mouse sobre os ícones **`?`**.
- Configurar o motor offline (FFmpeg, `whisper.cpp` e modelo) por uma janela visual que pede **permissão explícita antes de baixar** (feita apenas uma vez) e sempre oferece a opção de baixar tudo manualmente.

## Como executar localmente

### 1. Pré-requisitos

- **Node.js** 18 ou superior (usa apenas módulos nativos, não precisa rodar `npm install`).
- **FFmpeg** instalado no `PATH` do sistema ou copiado para `bin/ffmpeg/`.
- **whisper.cpp** (`whisper-cli` / `whisper-cli.exe`) no `PATH` ou na pasta `bin/`.
- **Um modelo Whisper em formato GGML** (`ggml-*.bin`) na pasta `modelos/`.

### 2. Onde baixar o whisper.cpp e o modelo

- **Binários do whisper.cpp:** baixe na página de releases oficial de [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp/releases) (escolha a versão CPU ou CUDA para placa NVIDIA).
- **Modelos GGML:** baixe no repositório [ggerganov/whisper.cpp no Hugging Face](https://huggingface.co/ggerganov/whisper.cpp/tree/main):
  - `ggml-large-v3-turbo-q5_0.bin` (~547 MB, recomendado para alta precisão em PT-BR).
  - `ggml-small-q5_1.bin` (~190 MB, opção mais leve para computadores sem placa de vídeo).

### 3. Organize as pastas

Coloque os arquivos baixados dentro da pasta do projeto seguindo este layout:

```text
transcritor-whisper-publico/
├── server.js
├── index.html
├── dicionario.txt
├── iniciar_windows.bat
├── bin/
│   ├── whisper-gpu/      # (opcional) whisper-cli.exe com CUDA + DLLs
│   ├── whisper-vulkan/   # (opcional) whisper-cli.exe com Vulkan + DLLs
│   ├── whisper-cpu/      # whisper-cli.exe (CPU) + DLLs
│   └── ffmpeg/           # (opcional) ffmpeg.exe se não estiver no PATH
└── modelos/
    └── ggml-large-v3-turbo-q5_0.bin
```

### 4. Inicie a interface

- **No Windows:** dê um duplo clique em `iniciar_windows.bat`.
- **No Linux, macOS ou terminal:** execute:

```bash
node server.js
```

Depois abra `http://localhost:3456` no navegador.

### Variáveis de ambiente opcionais

Se preferir apontar arquivos que já estão em outro lugar do computador, sem copiar para `bin/` ou `modelos/`:

- `PORT`: porta do servidor (padrão `3456`).
- `WHISPER_BIN`: caminho completo do executável `whisper-cli`.
- `WHISPER_MODEL`: caminho completo do modelo `ggml-*.bin`.
- `FFMPEG_BIN`: caminho completo do executável `ffmpeg`.

## Estrutura do projeto

- `server.js`: servidor HTTP local, conversão de áudio, execução do `whisper.cpp` e pós-correção fonética.
- `index.html`: interface web em arquivo único com player sincronizado, modo interativo e modal de ajuda.
- `dicionario.txt`: lista de termos e regras de substituição.
- `iniciar_windows.bat`: atalho para abrir o servidor no Windows.
