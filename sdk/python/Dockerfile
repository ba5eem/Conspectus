# Test image for the Python SDK (docker compose --profile sdk run --rm sdk-python).
FROM python:3.12-slim
RUN pip install --no-cache-dir "paho-mqtt>=2,<3"
WORKDIR /sdk
COPY . /sdk
RUN useradd -m sdk && chown -R sdk /sdk
USER sdk
CMD ["python", "-m", "unittest", "discover", "-s", "tests", "-v"]
