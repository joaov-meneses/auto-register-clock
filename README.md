# Auto Register Clock

API para registro automático de ponto com agendamento e geração de relatórios.

## Funcionalidades

- Registro automático de ponto
- Agendamento de registro de ponto
- Geração de relatórios de ponto
- Documentação Swagger

## Requisitos

- Node.js 14+
- NPM ou Yarn
- Chrome ou Chromium instalado

## Instalação

1. Clone o repositório
2. Instale as dependências:
```bash
npm install
```
3. Configure as variáveis de ambiente:
```bash
cp .env.example .env
```
4. Edite o arquivo `.env` com suas credenciais

## Uso

1. Inicie o servidor:
```bash
npm start
```

2. Acesse a documentação Swagger em `http://localhost:3000/api-docs`

## Endpoints

### POST /clock
Registra ponto automaticamente.

### POST /schedule
Agenda um registro de ponto para uma data/hora específica.

### DELETE /schedule/:scheduleId
Cancela um agendamento de ponto.

### GET /report
Gera um relatório de ponto para um período específico.

## Logs

Os logs são salvos na pasta `logs/`:
- `error.log`: Logs de erro
- `combined.log`: Todos os logs

## Licença

MIT 