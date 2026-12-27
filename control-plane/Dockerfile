# Build context: this folder, and "console" for the web console:
#   docker build --build-context console=console control-plane
FROM --platform=$BUILDPLATFORM node:24.24.0-alpine AS web
WORKDIR /console
COPY --from=console package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=console angular.json tsconfig.json tsconfig.app.json ./
COPY --from=console public public
COPY --from=console src src
RUN npm run build

FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0.405 AS build
WORKDIR /src
COPY global.json Directory.Build.props ./
COPY src/ControlPlane/ControlPlane.csproj src/ControlPlane/packages.lock.json src/ControlPlane/
RUN dotnet restore src/ControlPlane --locked-mode
COPY src src
RUN dotnet publish src/ControlPlane --no-restore -c Release -o /out -p:UseAppHost=false

# No shell and no package manager. It runs as a user without rights.
FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled
WORKDIR /app
COPY --from=build /out .
COPY --from=web /console/dist wwwroot
EXPOSE 8080
ENTRYPOINT ["dotnet", "ControlPlane.dll"]
