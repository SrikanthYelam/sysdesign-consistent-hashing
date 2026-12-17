# syntax=docker/dockerfile:1
# The build context is the repository root, because the tests use ../fixtures.

FROM mcr.microsoft.com/dotnet/sdk:11.0 AS source
WORKDIR /repo
COPY fixtures fixtures
COPY backend backend
WORKDIR /repo/backend

# Run with: docker build -f backend/Dockerfile --target test .
FROM source AS test
RUN dotnet test CacheRing.slnx -c Release

FROM source AS publish-api
RUN dotnet publish src/CacheRing.Api -c Release -o /out

FROM source AS publish-bench
RUN dotnet publish src/CacheRing.Bench -c Release -o /out

FROM mcr.microsoft.com/dotnet/runtime:11.0 AS bench
WORKDIR /app
COPY --from=publish-bench /out .
USER app
ENTRYPOINT ["dotnet", "CacheRing.Bench.dll"]

FROM mcr.microsoft.com/dotnet/aspnet:11.0 AS api
WORKDIR /app
COPY --from=publish-api /out .
USER app
EXPOSE 8080
ENTRYPOINT ["dotnet", "CacheRing.Api.dll"]
