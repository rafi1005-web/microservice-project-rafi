# Contoh rute untuk mencoba product_client. Di review-service-mu, pakai product_exists
# di tempat yang sekarang memeriksa product_id. Jalankan dari folder app/ (flask --app routes_contoh run).
from flask import Flask, jsonify

from clients.product_client import ProductServiceUnavailable, product_exists

app = Flask(__name__)


@app.post("/reviews/check/<int:product_id>")
def check(product_id):
    if not product_exists(product_id):
        return jsonify(message="Produk tidak ditemukan"), 404
    return jsonify(message="Produk ada"), 200


@app.errorhandler(ProductServiceUnavailable)
def product_down(error):
    return jsonify(message="product-service sedang bermasalah"), 503
